interface ImageSelection {id:string;threadId:string;file:File}

/** Never-started files can wait for a connection. In-flight uploads are not replayed. */
export class DeferredImageSelections {
  private readonly files=new Map<string,ImageSelection>();
  add(selection:ImageSelection):void {this.files.set(selection.id,selection);}
  remove(id:string):void {this.files.delete(id);}
  clear():void {this.files.clear();}
  take(connected:boolean):ImageSelection[] {
    if(!connected)return [];
    const files=[...this.files.values()];this.files.clear();return files;
  }
}

/** Uploads belong to draft image IDs, independently of the selected session. */
export class ImageUploadTasks {
  private readonly pending = new Map<string, AbortController>();

  async run<T>(id: string, send: (signal: AbortSignal) => Promise<T>): Promise<T | null> {
    const controller = new AbortController();
    this.pending.set(id, controller);
    try {
      const result = await send(controller.signal);
      return controller.signal.aborted ? null : result;
    } catch (error) {
      if (controller.signal.aborted) return null;
      throw error;
    } finally {
      if (this.pending.get(id) === controller) this.pending.delete(id);
    }
  }
  cancel(id: string): void {
    const controller = this.pending.get(id);
    this.pending.delete(id);
    controller?.abort();
  }
  cancelAll(): void {
    for (const id of this.pending.keys()) this.cancel(id);
  }
}
