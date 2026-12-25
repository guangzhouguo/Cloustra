import { runHarness } from './engine.mjs'

// The APK keeps the offline runtime self-test. No user input or credential is accepted by this bridge.
delete process.env.DEEPSEEK_API_KEY
delete process.env.DEEPSEEK_BASE_URL
try {
  let raw = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) {
    raw += chunk
    if (raw.length > 64) throw new Error()
  }
  const request = JSON.parse(raw)
  if (request?.probe !== true || Object.keys(request).length !== 1) throw new Error()
  const result = await runHarness({ probe: true })
  process.stdout.write(JSON.stringify(result) + '\n')
} catch {
  process.stdout.write(JSON.stringify({ error: '手机引擎仅支持离线自检。请在工作台使用账号主机会话。' }) + '\n')
  process.exitCode = 1
}
