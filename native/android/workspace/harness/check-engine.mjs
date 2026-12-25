import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { runHarness } from './engine.mjs'

// The upstream provider still performs its real HTTP, stream parsing and tool dispatch.
export async function checkPhoneEngine() {
  const fixture = '测试通知：会议改到周三'
  const traffic = []
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    traffic.push(body)
    const id = traffic.length
    const command = [
      { name: 'read_selected_notification', input: {} },
      { name: 'propose_tap', input: { label: '查看日程' } },
    ][id - 1]
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const event = (type, fields = {}) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...fields }) + '\n\n')
    event('message_start', { message: { type: 'message', id: 'm' + id, role: 'assistant', model: body.model,
      content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } })
    const block = command ? { type: 'tool_use', id: 't' + id, name: command.name, input: {} } : { type: 'text', text: '' }
    event('content_block_start', { index: 0, content_block: block })
    event('content_block_delta', { index: 0, delta: command
      ? { type: 'input_json_delta', partial_json: JSON.stringify(command.input) } : { type: 'text_delta', text: '请在手机上确认。' } })
    event('content_block_stop', { index: 0 })
    event('message_delta', { delta: { stop_reason: command ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 10 } })
    event('message_stop')
    res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const previous = process.env.DEEPSEEK_API_KEY
  process.env.DEEPSEEK_API_KEY = 'local-fixture-key'
  try {
    const baseURL = 'http://127.0.0.1:' + server.address().port + '/anthropic'
    const reply = await runHarness({ prompt: '看选中的通知，提议点查看日程', notification: fixture }, { baseURL })
    assert.deepEqual(reply, { text: '请在手机上确认。', tap: '查看日程' })
    assert.deepEqual(traffic[0].tools.map(tool => tool.name).sort(), ['propose_tap', 'read_selected_notification'])
    assert.equal(JSON.stringify(traffic[0].messages).includes(fixture), false)
    assert.equal(JSON.stringify(traffic[1].messages).includes(fixture), true)
    assert.equal(JSON.stringify(traffic[2].messages).includes('No button has been pressed'), true)
  } finally {
    if (previous === undefined) delete process.env.DEEPSEEK_API_KEY
    else process.env.DEEPSEEK_API_KEY = previous
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await checkPhoneEngine()
  console.log('Selected notification, model tool calls and single tap proposal passed.')
}
