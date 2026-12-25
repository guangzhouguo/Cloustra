import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { checkPhoneEngine } from './check-engine.mjs'

test('the mobile Harness reads one shared notification and proposes a locally confirmed tap', checkPhoneEngine)

function runPhoneBridge(input) {
  const offline = `import { Socket } from 'node:net'
    Socket.prototype.connect = globalThis.fetch = () => { throw Error("offline test") }`
  return spawnSync(process.execPath, [
    '--import=data:text/javascript,' + encodeURIComponent(offline),
    fileURLToPath(new URL('./main.mjs', import.meta.url)),
  ], {
    env: { DEEPSEEK_API_KEY: 'fixture-environment-key' },
    input: JSON.stringify(input), encoding: 'utf8', timeout: 5000,
  })
}

test('the APK bridge permits only the offline self-test', () => {
  const probe = runPhoneBridge({ probe: true })
  expect(probe.status).toBe(0)
  expect(JSON.parse(probe.stdout)).toEqual({ engine: 'DeepSeek Harness', node: process.version, ready: true })
  for (const input of [
    { prompt: 'fixture-message', key: 'fixture-key' },
    { probe: true, key: 'fixture-key' },
    { probe: true, notification: 'fixture-notification' },
    { prompt: 'fixture-message' },
  ]) {
    const reply = runPhoneBridge(input)
    expect(reply.status).toBe(1)
    expect(JSON.parse(reply.stdout).error).toContain('账号主机')
    expect(reply.stdout + reply.stderr).not.toContain('fixture')
  }
})
