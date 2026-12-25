import {z} from 'zod';
import {
  type PersonalArea,
  type PersonalMeta,
  requestMeta,
  personalNames,
  querySchema,
  ledgerChange,
  reminderChange,
  yearChange,
  claimChange,
  type YearEvent,
  type Alert,
} from '../../shared/personal/domain.js';
import {assistInput, personalPart, reminderCheck, reminderDevice} from '../../shared/remote/personal.js';
import type {ItineraryStore} from '../itinerary.js';
import {json, type RemoteContext, type RemoteHandlers} from '../remote/types.js';
import type {NotificationService} from '../notifications/service.js';
import type {PersonalMonitor} from './monitor.js';
import type {personalAssistant} from './assistant.js';
import {digest, failure, type PersonalRecords} from './records.js';
import {ledgerPage, saveLedger} from './ledger.js';
import {claimPage, saveClaim, putPart, readPart} from './claims.js';
import {reminderPage, saveReminder} from './reminders.js';
import {yearPage, saveYear, resolveEvents, sourceEvents} from './yearbook.js';

type Identity = PersonalMeta & {owner: string};
export interface PersonalServices {
  monitor?: PersonalMonitor;
  assistant?: ReturnType<typeof personalAssistant>;
  notifications?: NotificationService;
}
export interface DeviceBinding {
  owner: string;
  deviceId: string;
  since: string;
}
function notificationOwner(context: RemoteContext) {
  if (context.accessMode === 'local') return 'local';
  // Direct peers carry the same authenticated public session as HTTP.
  if (context.accessMode === 'public' && context.principal?.sessionId) {
    return 'public:' + context.principal.sessionId;
  }
  return context.fileOwner?.replace(/:preview$/, '') ?? '';
}
export function deliverPersonalAlerts(records: PersonalRecords, owner: string, notifications?: NotificationService) {
  if (!notifications) return;
  const devices = records.all<DeviceBinding>(owner, 'push-device');
  if (!devices.length) return;
  const alerts = records.db
    .prepare(
      "SELECT body FROM personal_records WHERE owner=? AND kind='alert' AND json_extract(body,'$.read')=0 AND day>=?",
    )
    .all(owner, new Date(Date.now() - 3600000).toISOString().slice(0, 10));
  for (const r of alerts) {
    const a: Alert = JSON.parse(String(r.body));
    if (Date.now() - Date.parse(a.date) > 15 * 60000) continue;
    for (const d of devices) if (a.date >= d.since) notifications.personal(d.owner, d.deviceId, a.id, a.date);
  }
}
export function personalHandlers(
  store: () => ItineraryStore,
  identify: (c: RemoteContext) => Identity,
  services: PersonalServices = {},
): RemoteHandlers {
  function scoped(c: RemoteContext, archive?: string) {
    const who = identify(c);
    if (archive !== undefined && who.archive !== archive) throw failure('当前账号或主机档案已变化，请刷新。', 403);
    return who;
  }
  const inflight = new Set<string>();
  const handlers: RemoteHandlers = {};
  for (const area of Object.keys(personalNames) as PersonalArea[]) {
    handlers['personal.' + area + '.list'] = async (call, c) => {
      const {owner, ...meta} = scoped(c),
        archive = store(),
        db = archive.personal,
        q = querySchema.parse(call.query);
      const data =
        area === 'ledger'
          ? ledgerPage(db, owner, q)
          : area === 'reminders'
            ? reminderPage(db, owner, q)
            : area === 'claims'
              ? claimPage(db, owner, q, archive.list(owner).entries)
              : yearPage(db, owner, q, archive.list(owner).entries);
      return json({...meta, ...data});
    };
    handlers['personal.' + area + '.change'] = async (call, c) => {
      const body = z
          .object({...requestMeta, change: z.unknown()})
          .strict()
          .parse(call.body),
        who = scoped(c, body.archive),
        instance = store(),
        db = instance.personal;
      const result = db.once(who.owner, body.requestId, {area, change: body.change}, () => {
        if (area === 'ledger') return saveLedger(db, who.owner, ledgerChange.parse(body.change));
        if (area === 'reminders') return saveReminder(db, who.owner, reminderChange.parse(body.change), who.canUseHost);
        if (area === 'claims')
          return saveClaim(db, who.owner, claimChange.parse(body.change), instance.list(who.owner).entries);
        return saveYear(db, who.owner, yearChange.parse(body.change), instance.list(who.owner).entries);
      });
      if (area === 'reminders') {
        services.monitor?.reschedule();
        deliverPersonalAlerts(db, who.owner, services.notifications);
      }
      return json(result);
    };
  }
  handlers['personal.file.put'] = async (call, c) => {
    const v = personalPart.parse(call.body),
      who = scoped(c, v.archive);
    return json(putPart(store().personal, who.owner, v.hash, v.size, v.index, v.data));
  };
  handlers['personal.file.read'] = async (call, c) => {
    const who = scoped(c, call.query.archive);
    return json(readPart(store().personal, who.owner, call.params.hash, Number(call.query.index)));
  };
  handlers['personal.reminders.deviceStatus'] = async (call, c) => {
    const who = scoped(c, call.query.archive),
      transport = notificationOwner(c);
    return json({
      enabled: !!store().personal.get(
        who.owner,
        'push-device',
        digest(JSON.stringify([transport, call.query.deviceId])),
      ),
    });
  };
  handlers['personal.reminders.device'] = async (call, c) => {
    const v = reminderDevice.parse(call.body),
      who = scoped(c, v.archive),
      db = store().personal,
      transport = notificationOwner(c);
    if (!transport || !services.notifications) throw failure('这台主机的设备推送尚未开启。', 503);
    const notifications = services.notifications,
      id = digest(JSON.stringify([transport, v.deviceId]));
    return json(
      db.once(who.owner, v.requestId, {device: v.deviceId, enabled: v.enabled, transport}, () => {
        if (v.enabled) {
          const status = notifications.status(transport, v.deviceId);
          if (!status.subscribed || !status.preferences.enabled)
            throw failure('请先开启此设备的云舱通知。');
          db.put(who.owner, 'push-device', id, '', '', {
            owner: transport,
            deviceId: v.deviceId,
            since: new Date().toISOString(),
          });
        } else {
          db.remove(who.owner, 'push-device', id);
          notifications.cancelPersonal(transport, v.deviceId);
        }
        return {enabled: v.enabled};
      }),
    );
  };
  handlers['personal.reminders.check'] = async (call, c) => {
    const v = reminderCheck.parse(call.body),
      who = scoped(c, v.archive),
      db = store().personal;
    if (!who.canUseHost || !services.monitor) throw failure('请从主机所有者的云舱检查商品。', 403);
    const old = db.get<{id: string}>(who.owner, 'checked', v.requestId);
    if (old) {
      if (old.id !== v.id) throw failure('请求内容已变化。');
      return json({ok: true});
    }
    await services.monitor.check(who.owner, v.id);
    scoped(c, v.archive);
    db.put(who.owner, 'checked', v.requestId, '', '', {id: v.id});
    return json({ok: true});
  };
  handlers['personal.assist'] = async (call, c) => {
    const v = assistInput.parse(call.body),
      who = scoped(c, v.archive),
      instance = store(),
      db = instance.personal;
    const key = digest(JSON.stringify([who.owner, v.requestId])),
      signature = digest(JSON.stringify([v.area, v.year, v.ids]));
    const existing = db.get<{signature: string; result: unknown}>(who.owner, 'suggestion', v.requestId);
    if (existing) {
      if (existing.signature !== signature) throw failure('整理范围已变化。');
      return json(existing.result);
    }
    if (!services.assistant) throw failure('请先在云舱模型设置中连接小舱。', 503);
    if (inflight.has(key)) throw failure('正在整理同一批记录。');
    const rows: Pick<YearEvent, 'id' | 'kind' | 'title' | 'detail'>[] = [];
    if (v.area === 'ledger') {
      for (const id of new Set(v.ids)) {
        const o = db.get<{title: string; merchant: string}>(who.owner, 'order', id);
        if (o) rows.push({id, kind: '消费', title: o.title, detail: o.merchant});
      }
    } else
      rows.push(
        ...resolveEvents(
          db,
          who.owner,
          v.year,
          v.ids,
          sourceEvents(db, who.owner, instance.list(who.owner).entries).extra,
        ),
      );
    if (!rows.length) throw failure('所选记录已变化。');
    inflight.add(key);
    try {
      const result = await services.assistant(who.owner, v.requestId, v.area, rows, c);
      scoped(c, v.archive);
      db.put(who.owner, 'suggestion', v.requestId, '', '', {signature, result});
      return json(result);
    } finally {
      inflight.delete(key);
    }
  };
  return handlers;
}
