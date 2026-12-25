"""Independent offline acceptance of all retained P14 fault ledgers; no model calls."""
import argparse
import hashlib
import json
from pathlib import Path

MODES = ['parallel', 'lost_ack', 'native_lost_ack', 'in_flight_cancel', 'late_cancel',
         'pre_dispatch_cancel', 'known_rejection', 'controller_crash']


def verify(root):
    checks = 0
    rows = []

    def check(value, label):
        nonlocal checks
        checks += 1
        if not value:
            raise AssertionError(label)

    for mode in MODES:
        directory = root / ('p14-live-' + mode)
        read = lambda name: json.loads((directory / name).read_text())
        summary, snapshot, receipts = [read(n + '.private.json') for n in ['summary', 'snapshot', 'requests']]
        manifest = read('manifest.private.json')
        check(summary['mode'] == mode and manifest['mode'] == mode, mode + ': identity')
        check(summary.get('error') is None, mode + ': harness error')
        check(summary['identityUnchanged'] and summary['processAudits']['passed'], mode + ': build/processes')
        run = snapshot['run']
        check(run['id'] == manifest['runId'], mode + ': run binding')
        check(run['gatewayContract'] == manifest['contract'], mode + ': immutable contract')
        commands = {c['id']: c for c in snapshot['commands']}
        for receipt in receipts:
            command = commands[receipt['commandId']]
            check(command['role'] == 'worker' and command['clientMessageId'] == receipt['clientMessageId'], mode + ': command binding')
            check(command['threadId'] == receipt['threadId'] and receipt['threadId'].startswith('deepseek-thread-'), mode + ': local thread')
            check(receipt['requestId'].startswith('gateway-request-') and receipt['requestId'] != receipt['responseId'], mode + ': identity distinction')
            hashed = hashlib.sha256(json.dumps(command['input'], ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()
            check(receipt['inputSha256'] == hashed, mode + ': input binding')
            if receipt['state'] == 'completed':
                check(receipt['responseId'] and receipt['observedModel'] == 'deepseek-flash', mode + ': real model response')
            if receipt.get('cancel'):
                check(receipt['cancel']['remoteCancelConfirmed'] is False, mode + ': no remote stop claim')
        for command in commands.values():
            if command['role'] == 'main' and command['turnId']:
                check(not command['turnId'].startswith('gateway-request-'), mode + ': genuine native binding')
        expected_posts = {'parallel': 2, 'known_rejection': 2, 'pre_dispatch_cancel': 0}.get(mode, 1)
        check(summary['postAttempts'] == expected_posts, mode + ': POST count')
        if mode in ['parallel', 'lost_ack', 'native_lost_ack', 'known_rejection']:
            check(run['status'] == 'completed', mode + ': completed')
            report = json.loads(run['finalReport'])
            check(report == {'workerValue': 17 + 25, 'mainValue': 2 * (17 + 25)}, mode + ': independent arithmetic')
            check(bool(run['ownContribution']), mode + ': main contribution')
            check(len(snapshot['artifacts']) == (2 if mode == 'parallel' else 1), mode + ': artifacts')
            check(all(t['status'] == 'accepted' for t in snapshot['tasks']), mode + ': review')
        elif mode == 'controller_crash':
            check(run['status'] == 'blocked' and run['blockedReason'] == 'DELIVERY_UNKNOWN', mode + ': safely blocked')
            check(summary['unknownRetryRejected'] and summary['reconcileAddedNoCommands'] and summary['noReplayVerified'], mode + ': recovery never replays')
            check(receipts[0]['state'] == 'dispatching' and receipts[0]['responseId'] is None, mode + ': terminal absent from production journal')
            observer = read('fault.private.json')['receipt']
            check(observer['state'] == 'completed' and bool(observer['responseId']), mode + ': genuine response before crash')
        else:
            check(run['status'] == 'cancelled', mode + ': cancelled')
        if mode in ['controller_crash', 'pre_dispatch_cancel', 'in_flight_cancel', 'late_cancel']:
            check(not snapshot['artifacts'] and run['finalReport'] is None, mode + ': no cancelled/unknown work accepted')
        if mode in ['lost_ack', 'native_lost_ack']:
            check(summary['reached'] and summary['reconcileAddedNoCommands'] and summary['noReplayVerified'], mode + ': exact recovery')
            first, recovered = [read('after-' + name + '.private.json')['snapshot'] for name in ['first', 'reconcile']]
            bindings = lambda s: {c['id']: (c['threadId'], c['turnId']) for c in s['commands'] if c['turnId']}
            check(all(bindings(recovered).get(k) == v for k, v in bindings(first).items()), mode + ': preserve original turn binding')
        if mode == 'parallel':
            workers = [c for c in commands.values() if c['role'] == 'worker']
            event_time = lambda c, kind: next(e['createdAt'] for e in snapshot['events'] if e['type'] == kind and e['payload'].get('commandId') == c['id'])
            check(max(event_time(c, 'command.submission') for c in workers) < min(event_time(c, 'command.finished') for c in workers), mode + ': real worker interval overlap')
        if mode == 'known_rejection':
            check(receipts[0]['state'] == 'rejected' and receipts[0]['httpStatus'] == 401 and receipts[1]['state'] == 'completed', mode + ': explicit known-failure retry')
        rows.append({'mode': mode, 'passed': True, 'status': run['status'], 'postAttempts': summary['postAttempts']})
    cli = json.loads((root / 'p14-cli-status.private.json').read_text())
    check(cli['run']['status'] == 'completed', 'generic CLI completed')
    check(json.loads(cli['run']['finalReport']) == {'workerValue': 17 + 25, 'mainValue': 2 * (17 + 25)}, 'generic CLI independent arithmetic')
    check(cli['measurements']['counts']['knownTurns'] == 2 and cli['measurements']['counts']['localRequestBindings'] == 1, 'generic CLI distinct bindings')
    final_cli = json.loads((root / 'p14-cli-final-resume.private.json').read_text())
    check(final_cli['run']['status'] == 'completed', 'final-build CLI completed')
    check(json.loads(final_cli['run']['finalReport']) == {'workerValue': 17 + 25, 'mainValue': 2 * (17 + 25)}, 'final-build CLI independent arithmetic')
    check(final_cli['measurements']['counts']['knownTurns'] == 2 and final_cli['measurements']['counts']['localRequestBindings'] == 1, 'final-build CLI distinct bindings')
    return {'passed': True, 'checks': checks, 'scenarios': rows, 'genericCliPassed': True, 'finalBuildCliPassed': True}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--evidence-root', required=True, type=Path)
    args = parser.parse_args()
    print(json.dumps(verify(args.evidence_root), indent=2))
