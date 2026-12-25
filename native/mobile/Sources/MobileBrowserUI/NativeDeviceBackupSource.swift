#if os(iOS)
import Foundation
import Contacts
import EventKit
import MobileCore

/// System data is exported as a versioned file, never written back to the
/// phone. Keeping this on protocol v1's app-backup source supports older brains.
struct NativeDeviceBackupSource: Sendable {
    let source: String
    private let bytes: Data
    private let contentHash: String
    var item: NativeSyncItem {
        NativeSyncItem(key: "system-export:\(source)", path: source == "contacts" ? "通讯录/contacts.vcf" : "日历/calendar.ics", stamp: contentHash)
    }
    static let supported: Set<String> = ["contacts", "calendar"]

    static func checkPermission(_ source: String) throws {
        if source == "contacts" {
            let status = CNContactStore.authorizationStatus(for: .contacts)
            if status == .authorized { return }
            if #available(iOS 18.0, *), status == .limited { return }
            throw NativeSyncFailure.message(mobileText("请在系统设置中允许云舱读取通讯录，再继续备份", "Please allow Cloustra to access the contact list in the system settings before proceeding with the backup"))
        }
        guard source == "calendar", EKEventStore.authorizationStatus(for: .event) == .fullAccess else {
            throw NativeSyncFailure.message(mobileText("请在系统设置中允许云舱读取日历，再继续备份", "Please allow Cloustra to access the calendar in the system settings before proceeding with the backup"))
        }
    }

    init(source: String, cancelled: @escaping () -> Bool) throws {
        try Self.checkPermission(source)
        self.source = source
        bytes = try source == "contacts" ? Self.contacts(cancelled: cancelled) : Self.calendar(cancelled: cancelled)
        try Self.checkPermission(source)
        guard !cancelled() else { throw CancellationError() }
        guard bytes.count <= 32 * 1024 * 1024 else { throw NativeSyncFailure.message(mobileText("系统数据导出超过 32 MiB，请缩小授权范围后重试", "The system data export exceeds 32 MiB. Please reduce the authorization scope and try again")) }
        contentHash = nativeSyncHash(bytes)
    }

    func copy(to file: URL) throws {
        try Self.checkPermission(source)
        try bytes.write(to: file, options: .atomic)
        try FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: file.path)
        let output = try FileHandle(forWritingTo: file); defer { try? output.close() }; try output.synchronize()
    }

    private static func contacts(cancelled: @escaping () -> Bool) throws -> Data {
        // Do not request CNContactNoteKey: it requires a separate entitlement.
        // Photos are also intentionally excluded from this small text backup.
        let keys: [CNKeyDescriptor] = [CNContactIdentifierKey, CNContactGivenNameKey, CNContactMiddleNameKey,
            CNContactFamilyNameKey, CNContactNamePrefixKey, CNContactNameSuffixKey, CNContactNicknameKey,
            CNContactOrganizationNameKey, CNContactDepartmentNameKey, CNContactJobTitleKey,
            CNContactPhoneNumbersKey, CNContactEmailAddressesKey, CNContactPostalAddressesKey,
            CNContactUrlAddressesKey, CNContactBirthdayKey].map { $0 as CNKeyDescriptor }
        let request = CNContactFetchRequest(keysToFetch: keys)
        var records: [(String, [String])] = [], failure: Error?, byteCount = 0
        try CNContactStore().enumerateContacts(with: request) { contact, stop in
            if cancelled() { failure = CancellationError(); stop.pointee = true; return }
            if records.count >= 20000 { failure = NativeSyncFailure.message(mobileText("通讯录超过 20000 条，未替换已有备份", "The contact list exceeds 20,000 items, and no backup has been created for the existing entries")); stop.pointee = true; return }
            let escape = BackupText.escape
            let fullName = [contact.namePrefix, contact.givenName, contact.middleName, contact.familyName, contact.nameSuffix].filter { !$0.isEmpty }.joined(separator: " ")
            var lines = ["BEGIN:VCARD", "VERSION:3.0", "UID:urn:cloustra:contact:\(nativeSyncHash(Data(contact.identifier.utf8)))",
                "N:\([contact.familyName,contact.givenName,contact.middleName,contact.namePrefix,contact.nameSuffix].map(escape).joined(separator: ";"))",
                "FN:\(escape(fullName.isEmpty ? contact.organizationName : fullName))"]
            if !contact.nickname.isEmpty { lines.append("NICKNAME:\(escape(contact.nickname))") }
            if !contact.organizationName.isEmpty || !contact.departmentName.isEmpty { lines.append("ORG:\(escape(contact.organizationName));\(escape(contact.departmentName))") }
            if !contact.jobTitle.isEmpty { lines.append("TITLE:\(escape(contact.jobTitle))") }
            var group = 0
            func add(_ kind: String, _ value: String, label: String?) {
                group += 1
                lines.append("item\(group).\(kind):\(value)")
                if let label { lines.append("item\(group).X-ABLabel:\(escape(CNLabeledValue<NSString>.localizedString(forLabel: label)))") }
            }
            for phone in contact.phoneNumbers { add("TEL", escape(phone.value.stringValue), label: phone.label) }
            for email in contact.emailAddresses { add("EMAIL", escape(email.value as String), label: email.label) }
            for url in contact.urlAddresses { add("URL", BackupText.uri(url.value as String), label: url.label) }
            for address in contact.postalAddresses {
                let v = address.value
                add("ADR", ["","",v.street,v.city,v.state,v.postalCode,v.country].map(escape).joined(separator: ";"), label: address.label)
            }
            if let birthday = contact.birthday, let month = birthday.month, let day = birthday.day {
                let year = birthday.year ?? 1604
                let property = birthday.year == nil ? "BDAY;X-APPLE-OMIT-YEAR=1604" : "BDAY"
                lines.append(property + String(format: ":%04d-%02d-%02d", year, month, day))
            }
            lines.append("END:VCARD")
            byteCount += lines.reduce(0) { $0 + $1.utf8.count + 2 }
            if byteCount > 32 * 1024 * 1024 { failure = NativeSyncFailure.message(mobileText("通讯录导出超过 32 MiB，未替换已有备份", "Exporting contacts exceeded 32 MiB; existing backups were not replaced")); stop.pointee = true; return }
            records.append((contact.identifier, lines))
        }
        if let failure { throw failure }
        guard !records.isEmpty else { throw NativeSyncFailure.message(mobileText("当前没有可读取的联系人，已保留主机上原有备份", "No contacts available for reading. The original backup on the Host has been retained")) }
        return BackupText.document(records.sorted { $0.0 < $1.0 }.flatMap { $0.1 })
    }

    private static func calendar(cancelled: @escaping () -> Bool) throws -> Data {
        let store = EKEventStore(), clock = Calendar(identifier: .gregorian)
        let today = clock.startOfDay(for: Date())
        guard let start = clock.date(byAdding: .year, value: -1, to: today), let end = clock.date(byAdding: .year, value: 2, to: today) else {
            throw NativeSyncFailure.message(mobileText("无法确定日历备份时间范围", "Unable to determine the backup time range for the calendar"))
        }
        let predicate = store.predicateForEvents(withStart: start, end: end, calendars: nil)
        var events: [EKEvent] = [], overflow = false
        store.enumerateEvents(matching: predicate) { event, stop in
            if cancelled() { stop.pointee = true; return }
            if events.count >= 20000 { overflow = true; stop.pointee = true; return }
            events.append(event)
        }
        guard !cancelled() else { throw CancellationError() }
        guard !overflow else { throw NativeSyncFailure.message(mobileText("日历超过 20000 个日程，未替换已有备份", "The calendar contains over 20,000 appointments, and existing backups have not been replaced")) }
        guard !events.isEmpty else { throw NativeSyncFailure.message(mobileText("备份时间范围内没有可读取的日程，已保留主机上原有备份", "No schedules are available within the backup time range. The original backups on the host are retained")) }
        let formatter = DateFormatter(); formatter.locale = Locale(identifier: "en_US_POSIX"); formatter.calendar = clock
        formatter.timeZone = TimeZone(secondsFromGMT: 0); formatter.dateFormat = "yyyyMMdd'T'HHmmss'Z'"
        func stamp(_ date: Date) -> String { formatter.string(from: date) }
        let escape = BackupText.escape
        var lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Cloustra//Phone Backup//ZH", "CALSCALE:GREGORIAN",
            "X-WR-CALNAME:云舱日历备份", "X-CLOUSTRA-SCOPE:过去一年与未来两年的日程实例"]
        var records: [(String, [String])] = [], byteCount = 0
        for event in events {
            guard !cancelled() else { throw CancellationError() }
            guard let begins = event.startDate, let ends = event.endDate else { throw NativeSyncFailure.message(mobileText("存在无法读取的日程，未替换已有备份", "Some schedules are unreadable and no backups have been replaced")) }
            let key = event.calendarItemIdentifier + "|" + stamp(begins)
            var record = ["BEGIN:VEVENT", "UID:\(nativeSyncHash(Data(key.utf8)))@cloustra", "DTSTAMP:\(stamp(event.lastModifiedDate ?? event.creationDate ?? begins))"]
            if event.isAllDay {
                let day = DateFormatter(); day.locale = Locale(identifier: "en_US_POSIX"); day.calendar = clock
                day.timeZone = event.timeZone ?? TimeZone.current; day.dateFormat = "yyyyMMdd"
                record += ["DTSTART;VALUE=DATE:\(day.string(from: begins))", "DTEND;VALUE=DATE:\(day.string(from: ends))"]
            } else { record += ["DTSTART:\(stamp(begins))", "DTEND:\(stamp(ends))"] }
            record.append("SUMMARY:\(escape(event.title ?? ""))")
            if let location = event.location { record.append("LOCATION:\(escape(location))") }
            if let notes = event.notes { record.append("DESCRIPTION:\(escape(notes))") }
            if let url = event.url { record.append("URL:\(BackupText.uri(url.absoluteString))") }
            record.append("CATEGORIES:\(escape(event.calendar.title))")
            record.append("END:VEVENT")
            byteCount += record.reduce(0) { $0 + $1.utf8.count + 2 }
            guard byteCount <= 32 * 1024 * 1024 else { throw NativeSyncFailure.message(mobileText("日历导出超过 32 MiB，未替换已有备份", "Calendar export exceeds 32 MiB; existing backups were not replaced")) }
            records.append((key, record))
        }
        lines += records.sorted { $0.0 < $1.0 }.flatMap { $0.1 }
        lines.append("END:VCALENDAR")
        return BackupText.document(lines)
    }
}
#endif
