// Assemble only the declared Anthropic message blocks. Tool arguments are
// validated by the same final decision parser used for non-streaming servers.
export class CopilotMessageStream {
  private blocks = new Map<number, { value: any; args: string; closed: boolean }>();
  private stop: string | undefined;
  private started = false;
  finished = false;

  accept(event: any): string {
    const invalid = () => Error('模型语音事件不完整。');
    if (event.type === 'message_start') {
      if (this.started || event.message?.role !== 'assistant') throw invalid();
      this.started = true;
    } else if (event.type === 'content_block_start') {
      if (
        !this.started ||
        !Number.isInteger(event.index) ||
        event.index !== this.blocks.size ||
        !['text', 'thinking', 'redacted_thinking', 'tool_use'].includes(event.content_block?.type)
      )
        throw invalid();
      this.blocks.set(event.index, { value: { ...event.content_block }, args: '', closed: false });
      if (event.content_block.type === 'text') return event.content_block.text ?? '';
    } else if (event.type === 'content_block_delta' || event.type === 'content_block_stop') {
      const block = this.blocks.get(event.index);
      if (!block || block.closed) throw invalid();
      if (event.type === 'content_block_stop') {
        if (block.args) block.value.input = JSON.parse(block.args);
        block.closed = true;
      } else if (
        block.value.type === 'text' &&
        event.delta?.type === 'text_delta' &&
        typeof event.delta.text === 'string'
      ) {
        block.value.text += event.delta.text;
        return event.delta.text;
      } else if (
        block.value.type === 'tool_use' &&
        event.delta?.type === 'input_json_delta' &&
        typeof event.delta.partial_json === 'string'
      ) {
        block.args += event.delta.partial_json;
      } else if (!['thinking', 'redacted_thinking'].includes(block.value.type)) throw invalid();
    } else if (event.type === 'message_delta') {
      if (event.delta?.stop_reason) this.stop = event.delta.stop_reason;
    } else if (event.type === 'message_stop') {
      if (!this.stop || [...this.blocks.values()].some((block) => !block.closed)) throw invalid();
      this.finished = true;
    }
    return '';
  }

  message() {
    if (!this.finished) throw Error('模型语音回复中断。');
    return {
      stop_reason: this.stop,
      content: [...this.blocks.values()].map((block) => block.value),
    };
  }
}
