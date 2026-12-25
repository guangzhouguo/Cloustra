package com.cloustra.workspace

import org.json.JSONObject
import java.time.LocalDate
import java.time.ZoneId

/** Strictly positive, single upcoming departure. No passenger, seat, code or freeform notification data. */
internal data class RailDeparture(val train: String, val origin: String, val destination: String, val departure: Long) {
    fun json() = JSONObject().put("train", train).put("origin", origin).put("destination", destination).put("departure", departure)
    companion object {
        const val SOURCE = "com.MobileTicket"
        private val zone = ZoneId.of("Asia/Shanghai")
        private val day = Regex("""(?:(20\d{2})年)?(\d{1,2})月(\d{1,2})日""")
        private val time = Regex("""(?<!\d)([01]?\d|2[0-3])[:：]([0-5]\d)(?!\d)""")
        private val number = Regex("""(?<![A-Za-z0-9])([GDCZTK]\d{1,5})(?!\d)""")
        private val route = Regex("""(?:^|[\s，,。:：、】\d]|从|由)([\u4e00-\u9fa5]{2,8}?)站?\s*(?:至|到|→|—|-)\s*([\u4e00-\u9fa5]{2,8}?)站?(?=[\s，,。:：、\d]|$)""")
        private val unsafe = Regex("取消|停运|退票|改签|候补|待支付|失败|余票|变更|延误|晚点|验证码")
        fun parse(message: String, now: Long): RailDeparture? = runCatching {
            if (unsafe.containsMatchIn(message) || !Regex("开车|发车|出发|乘车|检票|车次|开往|次列车").containsMatchIn(message)) return null
            val d = day.findAll(message).singleOrNull()?.groupValues ?: return null
            val t = time.findAll(message).singleOrNull()?.groupValues ?: return null
            val train = number.findAll(message).singleOrNull()?.value ?: return null
            val stations = route.findAll(message).singleOrNull()?.groupValues ?: return null
            if (stations[1] == stations[2]) return null
            val today = java.time.Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
            var date = LocalDate.of(d[1].toIntOrNull() ?: today.year, d[2].toInt(), d[3].toInt())
            if (d[1].isEmpty() && date < today) date = date.plusYears(1)
            val departure = date.atTime(t[1].toInt(), t[2].toInt()).atZone(zone).toInstant().toEpochMilli()
            if (departure <= now || date > today.plusDays(60)) return null
            RailDeparture(train, stations[1], stations[2], departure)
        }.getOrNull()
        fun select(messages: List<String>, now: Long, tomorrow: Boolean): RailDeparture {
            val next = java.time.Instant.ofEpochMilli(now).atZone(zone).toLocalDate().plusDays(1)
            val results = messages.mapNotNull { parse(it, now) }.distinct().filter {
                !tomorrow || java.time.Instant.ofEpochMilli(it.departure).atZone(zone).toLocalDate() == next
            }
            check(results.isNotEmpty()) { "当前通知没有可唯一识别日期、发车时间、车次和起终站的行程。请在铁路 12306 核对，无法据此判断是否有票。" }
            check(results.size == 1) { "有多趟符合条件的车次，请先在铁路 12306 核对。" }
            return results.single()
        }
    }
}
