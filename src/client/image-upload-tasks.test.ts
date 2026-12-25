import { expect, it } from 'vitest';
import { ImageUploadTasks, DeferredImageSelections } from './image-upload-tasks';

function pendingUpload() {
  let signal!: AbortSignal;
  let finish!: (value: string) => void;
  return {
    send: (value: AbortSignal) => {
      signal = value;
      return new Promise<string>((resolve, reject) => {
        finish = resolve;
        signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true });
      });
    },
    signal: () => signal,
    finish: (value: string) => finish(value),
  };
}

it('cancels only the removed image and preserves another session upload', async () => {
  const tasks = new ImageUploadTasks(), removed = pendingUpload(), other = pendingUpload();
  const first = tasks.run('image-a', removed.send), second = tasks.run('image-b', other.send);
  tasks.cancel('image-a');
  expect(removed.signal().aborted).toBe(true);
  expect(other.signal().aborted).toBe(false);
  await expect(first).resolves.toBeNull();
  other.finish('attachment-b');
  await expect(second).resolves.toBe('attachment-b');
});

it('cancels every unfinished image when its workspace unmounts', async () => {
  const tasks = new ImageUploadTasks(), first = pendingUpload(), second = pendingUpload();
  const uploads = [tasks.run('image-a', first.send), tasks.run('image-b', second.send)];
  tasks.cancelAll();
  expect(first.signal().aborted).toBe(true); expect(second.signal().aborted).toBe(true);
  await expect(Promise.all(uploads)).resolves.toEqual([null, null]);
});

it('ignores a late success after the user removed its image', async () => {
  const tasks = new ImageUploadTasks();
  let finish!: (value: string) => void;
  const upload = tasks.run('image-a', () => new Promise<string>(resolve => { finish = resolve; }));
  tasks.cancel('image-a'); finish('late-attachment');
  await expect(upload).resolves.toBeNull();
});

it('preserves upload failures and releases completed task controllers', async () => {
  const tasks = new ImageUploadTasks();
  let signal!: AbortSignal;
  await expect(tasks.run('image-a', async current => { signal = current; throw new Error('server-rejected'); })).rejects.toThrow('server-rejected');
  tasks.cancelAll(); expect(signal.aborted).toBe(false);
  await expect(tasks.run('image-b', async () => 'attachment-b')).resolves.toBe('attachment-b');
});

it('can accept a new image after StrictMode cleanup and remount', async () => {
  const tasks = new ImageUploadTasks(), old = pendingUpload(), current = pendingUpload();
  const previous = tasks.run('image-a', old.send);
  tasks.cancelAll(); await expect(previous).resolves.toBeNull();
  const upload = tasks.run('image-b', current.send);
  expect(current.signal().aborted).toBe(false);
  current.finish('attachment-b'); await expect(upload).resolves.toBe('attachment-b');
});

it('holds offline image selections with their original session and starts each only once on reconnect',()=>{
 const selections=new DeferredImageSelections();const file=new File(['image'],'photo.png',{type:'image/png'});
 selections.add({id:'one',threadId:'thread-a',file});selections.add({id:'two',threadId:'thread-b',file});
 expect(selections.take(false)).toEqual([]);
 selections.remove('one');
 expect(selections.take(true)).toEqual([{id:'two',threadId:'thread-b',file}]);
 expect(selections.take(true)).toEqual([]);
 selections.add({id:'three',threadId:'thread-a',file});selections.clear();expect(selections.take(true)).toEqual([]);
});
