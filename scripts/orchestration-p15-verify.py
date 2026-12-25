"""Independent offline P15 contract, provenance and fault acceptance; no model calls."""
import argparse
import hashlib
import json
from pathlib import Path

MODES = ['normal', 'controller_crash', 'proposal_ack_loss', 'write_ack_loss', 'test_ack_loss',
         'unknown_response', 'cancel_response', 'cancel_proposal', 'cancel_after_write',
         'integrate_ack_loss', 'mixed_rejection']
CANCELLED = {'cancel_response', 'cancel_proposal', 'cancel_after_write'}


def raw_hash(value):
    return hashlib.sha256(value.encode() if isinstance(value, str) else value).hexdigest()


def json_hash(value):
    return raw_hash(json.dumps(value, ensure_ascii=False, separators=(',', ':')))


def verify(root, prefix):
    count = 0
    rows = []

    def check(value, label):
        nonlocal count
        count += 1
        if not value:
            raise AssertionError(label)

    for mode in MODES:
        directory = root / (prefix + mode)
        read = lambda name: json.loads((directory / name).read_text())
        manifest, summary, snap, receipts, records = [read(name + '.private.json') for name in
            ['manifest', 'summary', 'snapshot', 'requests', 'code-receipts']]
        run, contract = snap['run'], manifest['contract']
        journal = {r['key']: r['value'] for r in records}
        commands = {c['id']: c for c in snap['commands']}
        check(summary['error'] is None, mode + ': harness error')
        check(summary['identityUnchanged'] and summary['sourceUnchanged'], mode + ': build/source preserved')
        check(summary['processAudits']['passed'], mode + ': owned native cleanup')
        check(run['codeContract'] == contract and run['gatewayContract'] == manifest['gateway'], mode + ': immutable contracts')
        check(run['gatewayContract']['version'] == 2 and run['gatewayContract']['workerProvider'] == 'deepseek-code', mode + ': separate code capability')
        check(all(p['commandId'] in commands for p in summary['posts']), mode + ': observed POST binding')
        post_commands = [p['commandId'] for p in summary['posts']]
        check(len(set(post_commands)) == len(post_commands), mode + ': no command POST replay')
        for receipt in receipts:
            command = commands[receipt['commandId']]
            context = journal['gateway-code-input:' + command['id']]['context']
            check(receipt['inputSha256'] == json_hash(command['input']) == context['commandInputSha256'], mode + ': exact input binding')
            check(context['contractHash'] == json_hash(contract), mode + ': snapshot contract')
            check({f['path'] for f in context['files']} == set(contract['readFiles']), mode + ': exact readable snapshot')
            check(all(not f['path'].startswith('/') for f in context['files']), mode + ': no external file paths')
            if receipt['state'] == 'completed':
                check(receipt['responseId'] and receipt['observedModel'] == 'deepseek-flash', mode + ': genuine provider response')
            if receipt.get('cancel'):
                check(receipt['cancel']['remoteCancelConfirmed'] is False, mode + ': no false remote cancel claim')
        for task in snap['tasks']:
            slot = contract['workers'][task['taskKey']]
            if task['status'] == 'accepted':
                actor = f"{task['id']}:{task['revision']}:{task['attempt']}"
                publication = journal['published:' + actor]
                test = journal[publication['testReceipt']]
                check(publication['contractHash'] == json_hash(contract), mode + ': publication contract')
                check(test['passed'] and test['state'] == 'completed' and test['treeHash'] == publication['treeHash'], mode + ': real host test binding')
                check(set(publication['output']) == set(slot['requiredOutputFields']), mode + ': complete output contract')
                check(all(f['path'] in slot['writeFiles'] for f in publication['files']), mode + ': write permissions')
                check(journal['accepted:' + task['id']]['actor'] == actor, mode + ': acceptance binding')
                check(journal['inspected:' + actor]['publicationHash'] == json_hash(publication), mode + ': main inspection')
                check(journal['integrated:' + task['id']]['publicationHash'] == json_hash(publication), mode + ': exact integration')
                check(any(a['id'] == task['resultId'] and a['taskId'] == task['id'] for a in snap['artifacts']), mode + ': accepted artifact')
        for slot in ['main'] + list(contract['workers']):
            tree = Path(contract['workspaceRoot']) / 'workspaces' / slot
            for test in contract['testFiles']:
                check((tree / test).read_bytes() == (Path(contract['sourceRepo']) / test).read_bytes(), mode + ': immutable test ' + slot + '/' + test)
        if mode not in CANCELLED | {'unknown_response'}:
            check(run['status'] == 'completed' and summary['accepted'] == 2, mode + ': completed integration')
            final = journal['final']
            check(run['codeResult'] == final, mode + ': final run evidence')
            main = Path(contract['workspaceRoot']) / 'workspaces' / 'main'
            actual_tree = json_hash([[f, (main / f).read_text() if (main / f).exists() else None] for f in contract['readFiles']])
            check(actual_tree == final['treeHash'], mode + ': exact final tree')
            check(final['ownFiles'] and all(f in contract['main']['writeFiles'] for f in final['ownFiles']), mode + ': main implementation')
            check(any(k.startswith('effect:main:') and v['kind'] == 'write' and v['state'] == 'applied' and any(f['before'] != f['after'] for f in v['files']) for k, v in journal.items()), mode + ': substantive main edits')
            oracle = read('independent-oracle.private.json')
            check(oracle['passed'] and oracle['caseCount'] == 205, mode + ': independent code oracle')
        else:
            check(not snap['artifacts'] and 'final' not in journal and run.get('codeResult') is None, mode + ': no cancelled/unknown work accepted')
            check(not any(k.startswith('published:') for k in journal), mode + ': no publication')
            check(run['status'] == ('blocked' if mode == 'unknown_response' else 'cancelled'), mode + ': expected safe state')
            before, after = [read(name + '.private.json') for name in ['after-first', 'after-recovery']]
            check(before['trees'] == after['trees'], mode + ': reconciliation made no file changes')
            if mode == 'cancel_after_write':
                effects = [v for k, v in journal.items() if k.startswith('effect:') and v['actor'] != 'main']
                check(len(effects) == 1 and effects[0]['state'] == 'prepared', mode + ': retain exact partial write')
                check(not any(k.startswith('test:') and not k.startswith('test:main:') for k in journal), mode + ': no test after cancel')
            else:
                check(not any(k.startswith('effect:') and v['actor'] != 'main' for k, v in journal.items()), mode + ': no worker effects')
        if mode != 'normal':
            check(summary['reached'], mode + ': real injection reached')
        if mode in {'controller_crash', 'write_ack_loss', 'proposal_ack_loss', 'test_ack_loss', 'unknown_response', 'mixed_rejection'}:
            check(summary['noTargetReplay'] and summary['recoveryCreatedNoCommands'], mode + ': recovery only')
        if mode == 'unknown_response':
            check(summary['unknownRetryRejected'] and summary['postAttempts'] == 1, mode + ': unknown cannot retry')
            witness = read('gateway-fault.private.json')['receipt']
            check(witness['state'] == 'completed' and witness['responseId'], mode + ': genuine response before crash')
            check(receipts[0]['state'] == 'dispatching' and receipts[0]['responseId'] is None, mode + ': witness is not production authority')
        if mode == 'test_ack_loss':
            check(summary['unknownTests'] == 1, mode + ': unknown test retained')
            check(any(k.startswith('gateway-code-outcome:') and v['reason'] == 'CODE_TEST_RESULT_UNKNOWN' for k, v in journal.items()), mode + ': known host failure before explicit new attempt')
            check(any(c['role'] == 'worker' and c['attempt'] == 2 and c['status'] == 'completed' for c in commands.values()), mode + ': separate successful retry')
        if mode == 'mixed_rejection':
            check(any(r['state'] == 'rejected' and r['httpStatus'] == 401 for r in receipts), mode + ': genuine known rejection')
            first, recovered = [read(name + '.private.json') for name in ['after-first', 'after-recovery']]
            check(first['snapshot']['run']['blockedReason'] == 'WORKER_FAILED', mode + ': parallel known-failure block')
            check(any(c['status'] == 'unknown' for c in first['snapshot']['commands']) and not any(c['status'] == 'unknown' for c in recovered['snapshot']['commands']), mode + ': settle independent saved proposal')
        rows.append({'mode': mode, 'passed': True, 'status': run['status'], 'postAttempts': summary['postAttempts']})
    cli = json.loads((root / 'p15-cli-status-after-retry.private.json').read_text())
    cli_run = cli['snapshot']['run']
    cli_records = {r['key']: r['value'] for r in cli['receipts']}
    check(cli_run['status'] == 'completed', 'generic CLI completed')
    check(cli_run['gatewayContract']['version'] == 2, 'generic CLI exact capability')
    check(cli_records['final'] == cli_run['codeResult'], 'generic CLI final evidence')
    check(cli_records[cli_records['final']['testReceipt']]['passed'], 'generic CLI host test')
    check(cli_records['final']['ownFiles'] == ['src/invoice.mjs'], 'generic CLI real nested main implementation')
    check(all(t['status'] == 'accepted' for t in cli['snapshot']['tasks']), 'generic CLI main acceptance')
    first_cli = json.loads((root / 'p15-cli-resume-1.private.json').read_text())
    check(first_cli['snapshot']['run']['status'] == 'blocked', 'generic CLI failed attempt retained')
    check(any(r['key'].startswith('gateway-code-outcome:') and r['value']['reason'] == 'GATEWAY_CODE_INVALID_PROPOSAL' for r in first_cli['receipts']), 'generic CLI known failure proof')
    check(any(c['role'] == 'worker' and c['attempt'] == 2 and c['status'] == 'completed' for c in cli['snapshot']['commands']), 'generic CLI explicit new attempt')
    cli_oracle = json.loads((root / 'p15-cli-fixture/independent-oracle.private.json').read_text())
    check(cli_oracle['passed'] and cli_oracle['caseCount'] == 205, 'generic CLI independent oracle')
    check((root / 'p15-cli-fixture/independent-oracle-before-retry.private.json').exists(), 'generic CLI incomplete-tree observation retained')
    return {'passed': True, 'checks': count, 'scenarios': rows, 'genericCliPassed': True, 'independentCodeCases': 8 * 205}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--evidence-root', type=Path, required=True)
    parser.add_argument('--prefix', default='p15-verified-')
    args = parser.parse_args()
    print(json.dumps(verify(args.evidence_root, args.prefix), indent=2))
