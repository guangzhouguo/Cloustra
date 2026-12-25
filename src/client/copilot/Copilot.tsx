import { interfaceLanguage, uiText } from '../language';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { runCopilotTurn } from './control';
import { createCopilotVoice, type VoiceState } from './voice';
import { Icon } from '../icons';
import './copilot.css';

type Link = { label: string; sessionId: string };
type Message = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  links?: Link[];
  status?: 'pending' | 'done' | 'stopped' | 'failed';
};
type Payload = Omit<Parameters<typeof runCopilotTurn>[0], 'signal'>;
type Attempt = {
  payload: Payload;
  messageId: string;
  status: 'pending' | 'uncertain' | 'completed';
};
type Transcript = { messages: Message[]; notice: string; attempt?: Attempt };
type Conversation = Transcript & { draft: string; previous?: Transcript };
// Never write conversations to shared-origin localStorage, IndexedDB or cookies.
// The caller supplies the account + computer boundary; sessionId is turn context.
const conversations = new Map<string, Conversation>();
const fresh = (): Conversation => ({ messages: [], draft: '', notice: '' });
function conversation(scope: string) {
  if (!scope) return fresh();
  let value = conversations.get(scope);
  if (!value) {
    value = fresh();
    conversations.set(scope, value);
    if (conversations.size > 16) conversations.delete(conversations.keys().next().value!);
  }
  return value;
}
const labels: Record<VoiceState, string> = {
  idle: '语音未开启',
  listening: '正在听，你可以直接说',
  thinking: '正在思考',
  preparing: '正在准备播放',
  speaking: '小舱正在说',
  error: '语音暂时不可用',
};
export function Copilot(props: {
  onClose: () => void;
  onOpenSession: (id: string) => void;
  sessionId?: string;
  scope: string;
}) {
  return <CopilotPanel key={props.scope} {...props} />;
}
function CopilotPanel({
  onClose,
  onOpenSession,
  sessionId,
  scope,
}: {
  onClose: () => void;
  onOpenSession: (id: string) => void;
  sessionId?: string;
  scope: string;
}) {
  const [saved] = useState(() => conversation(scope)),
    [messages, setMessages] = useState(saved.messages),
    [draft, setDraft] = useState(saved.draft),
    [notice, setNotice] = useState(saved.notice),
    [pending, setPending] = useState(false),
    [firstSentence, setFirstSentence] = useState(''),
    [calling, setCalling] = useState(false),
    [muted, setMuted] = useState(false),
    [playbackBlocked, setPlaybackBlocked] = useState(false),
    [addressOnly, setAddressOnly] = useState(false),
    [voiceState, setVoiceState] = useState<VoiceState>('idle');
  const alive = useRef(true),
    epoch = useRef(0),
    voiceGeneration = useRef(0),
    voiceActive = useRef(false),
    voice = useRef<ReturnType<typeof createCopilotVoice> | undefined>(undefined),
    request = useRef<{ controller: AbortController; epoch: number; attempt: Attempt } | undefined>(
      undefined,
    ),
    session = useRef(sessionId),
    providedSession = useRef(sessionId),
    speakingPreview = useRef(false),
    sendVoice = useRef<(text: string) => void>(() => {}),
    lastSpeech = useRef<{ text: string; time: number } | undefined>(undefined),
    input = useRef<HTMLTextAreaElement>(null),
    log = useRef<HTMLDivElement>(null),
    follow = useRef(true);
  if (providedSession.current !== sessionId) {
    providedSession.current = sessionId;
    session.current = sessionId;
  }
  const edit = (value: string) => {
    saved.draft = value;
    setDraft(value);
  };
  const inform = (value: string) => {
    saved.notice = value;
    if (alive.current) setNotice(value);
  };
  const publish = (value: Message[]) => {
    saved.messages = value.slice(-80);
    if (alive.current) setMessages(saved.messages);
  };
  const mark = (id: string, status: Message['status']) =>
    publish(saved.messages.map((m) => (m.id === id ? { ...m, status } : m)));
  function openSession(id: string) {
    const previous = session.current;
    session.current = id;
    try {
      onOpenSession(id);
    } catch {
      session.current = previous;
      inform('会话暂时未打开，可以通过相关会话入口继续。');
    }
  }
  function cancel() {
    epoch.current++;
    speakingPreview.current = false;
    if (alive.current) setFirstSentence('');
    const current = request.current;
    request.current = undefined;
    if (current) {
      current.controller.abort();
      current.attempt.status = 'uncertain';
      mark(current.attempt.messageId, 'stopped');
      if (!saved.draft) saved.draft = current.attempt.payload.text;
      saved.notice = '';
      voice.current?.resumeInput();
    }
    if (alive.current) {
      setPending(false);
      setDraft(saved.draft);
      setNotice(saved.notice);
    }
  }
  function switchConversation() {
    if (request.current || voiceActive.current) return;
    // Keep the draft and allow undo until the first turn of the new conversation.
    const previous = saved.previous;
    saved.previous = previous ? undefined : {
      messages: saved.messages, notice: saved.notice, attempt: saved.attempt,
    };
    saved.attempt = previous?.attempt;
    follow.current = true;
    publish(previous?.messages ?? []);
    inform(previous?.notice ?? '');
    input.current?.focus();
  }
  function stopVoice() {
    voiceActive.current = false;
    lastSpeech.current = undefined;
    voice.current?.stop();
    speakingPreview.current = false;
    if (alive.current) {
      setCalling(false);
      setPlaybackBlocked(false);
      setVoiceState('idle');
    }
  }
  function hangup() {
    stopVoice();
    cancel();
  }
  function close() {
    hangup();
    onClose();
  }
  async function submit(text: string, spoken = false) {
    text = text.trim();
    if (!text || !alive.current) return;
    if (request.current) return;
    saved.previous = undefined;
    setPlaybackBlocked(false);
    voice.current?.pauseInput();
    let attempt: Attempt | undefined;
    // An explicit resend after a lost response uses the original delivery key.
    if (
      saved.attempt?.status === 'uncertain' &&
      saved.attempt.payload.text === text &&
      saved.attempt.payload.sessionId === session.current
    )
      attempt = saved.attempt;
    if (!attempt) {
      const history = saved.messages
        .filter((m) => !m.status || m.status === 'done')
        .slice(-16)
        .map(({ role, text }) => ({ role, text: text.slice(0, 4000) }));
      const messageId = crypto.randomUUID();
      attempt = {
        messageId,
        status: 'pending',
        payload: { text, history, sessionId: session.current, requestId: crypto.randomUUID() },
      };
      // The transport limit is UTF-8 JSON bytes, not JavaScript character count.
      // Preserve this utterance; shorten only the oldest submitted context.
      while (
        history.length &&
        new TextEncoder().encode(JSON.stringify(attempt.payload)).length > 96 * 1024
      )
        history.shift();
      publish([...saved.messages, { id: messageId, role: 'user', text, status: 'pending' }]);
    } else mark(attempt.messageId, 'pending');
    attempt.status = 'pending';
    saved.attempt = attempt;
    const controller = new AbortController(),
      turn = ++epoch.current;
    request.current = { controller, epoch: turn, attempt };
    setPending(true);
    inform('');
    if (saved.draft.trim() === text) edit('');
    const current = () => alive.current && epoch.current === turn && !controller.signal.aborted;
    try {
      let spokenPrefix = '',
        prefixFinished = false,
        remaining = '';
      const onSentence = (sentence: string) => {
        if (!current() || !request.current) return;
        setFirstSentence(sentence);
        if (!voiceActive.current) return;
        spokenPrefix = sentence;
        speakingPreview.current = true;
        voice.current?.speak(sentence, () => {
          prefixFinished = true;
          if (remaining && current() && voiceActive.current) voice.current?.speak(remaining);
        });
      };
      const greeting =
        spoken &&
        /^(?:(?:嘿|嗨|喂|小[舱仓])[，、。！!,.\s]*)?(?:你好|您好)[啊呀吗]?[，。！!？?\s]*$/u.test(
          text,
        );
      const result = greeting
        ? ({ text: '你好，我在听。' } as Awaited<ReturnType<typeof runCopilotTurn>>)
        : await runCopilotTurn({ ...attempt.payload, signal: controller.signal }, onSentence);
      if (!current()) return;
      speakingPreview.current = false;
      setFirstSentence('');
      attempt.status = 'completed';
      request.current = undefined;
      setPending(false);
      mark(attempt.messageId, 'done');
      const links = result.links
        ?.filter(
          (link) =>
            typeof link.label === 'string' &&
            link.label.trim() &&
            typeof link.sessionId === 'string' &&
            link.sessionId,
        )
        .slice(0, 12);
      publish([
        ...saved.messages,
        { id: crypto.randomUUID(), role: 'assistant', text: result.text, links, status: 'done' },
      ]);
      if (result.openSessionId) openSession(result.openSessionId);
      if (voiceActive.current) {
        try {
          if (spokenPrefix && result.text.startsWith(spokenPrefix)) {
            remaining = result.text.slice(spokenPrefix.length).trim();
            if (remaining && prefixFinished) await voice.current?.speak(remaining);
          } else await voice.current?.speak(result.text);
        } catch (error) {
          if (current() && voiceActive.current)
            inform(error instanceof Error ? error.message : '回复暂时无法朗读，可以继续打字。');
        }
      }
    } catch (error) {
      if (!current()) return;
      request.current = undefined;
      speakingPreview.current = false;
      setFirstSentence('');
      attempt.status =
        (error as { code?: string } | null)?.code === 'COPILOT_NOT_DISPATCHED'
          ? 'completed'
          : 'uncertain';
      setPending(false);
      voice.current?.resumeInput();
      mark(attempt.messageId, 'failed');
      if (!saved.draft) edit(attempt.payload.text);
      inform(error instanceof Error ? error.message : '暂时没有收到回复。');
    }
  }
  sendVoice.current = (text) => {
    if (!voiceActive.current || muted || !alive.current) return;
    let value = text.trim();
    const english = interfaceLanguage() === 'en';
    if (addressOnly) {
      const addressed = (english ? /^clouie\b[,.!?\s]*/iu : /^小[舱仓][，。！、,.!？?\s]*/u).exec(value);
      if (!addressed || !(value = value.slice(addressed[0].length).trim())) {
        if (!request.current) setVoiceState('listening');
        return;
      }
    }
    if (!value) return;
    const command = value.replace(/[，。！、,.!\s]/gu, '');
    const endCall = english
      ? /^(?:clouie)?(?:please)?(?:end(?:the)?(?:voice)?call|hangup)$/iu
      : /^(?:小[舱仓])?请?(?:结束语音通话|挂断通话)$/u;
    if (endCall.test(command)) {
      hangup();
      return;
    }
    const now = Date.now();
    // Native recognition may deliver the same final segment twice in one burst.
    if (lastSpeech.current?.text === value && now - lastSpeech.current.time < 1200) return;
    lastSpeech.current = { text: value, time: now };
    if (speakingPreview.current && request.current) {
      const previousDraft = saved.draft;
      cancel();
      edit(previousDraft);
    }
    void submit(value, true);
  };
  useEffect(() => {
    alive.current = true;
    const generation = ++voiceGeneration.current;
    const engine = createCopilotVoice({
      onText: (text) => {
        if (generation === voiceGeneration.current) sendVoice.current(text);
      },
      onPlaybackBlocked: () => {
        if (alive.current && generation === voiceGeneration.current && voiceActive.current)
          setPlaybackBlocked(true);
      },
      onState: (state, detail) => {
        if (!alive.current || generation !== voiceGeneration.current || !voiceActive.current)
          return;
        setVoiceState(state);
        if (state === 'speaking') setPlaybackBlocked(false);
        if (state === 'listening' && detail) inform(detail);
        if (state === 'error') {
          voiceActive.current = false;
          setCalling(false);
          inform(detail || '语音暂时不可用，可以继续打字。');
          engine.stop();
        }
      },
    });
    voice.current = engine;
    return () => {
      alive.current = false;
      voiceGeneration.current++;
      voiceActive.current = false;
      cancel();
      engine.stop();
      engine.interrupt();
      if (voice.current === engine) voice.current = undefined;
    };
  }, []);
  useEffect(() => {
    const node = log.current;
    if (node && follow.current) node.scrollTop = node.scrollHeight;
  }, [messages, pending, firstSentence, calling, notice]);
  useEffect(() => {
    const node = log.current;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      if (follow.current) node.scrollTop = node.scrollHeight;
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const el = input.current;
    if (!el || calling) return;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  }, [draft, calling]);
  useLayoutEffect(() => {
    if (!calling) input.current?.focus();
  }, [calling]);
  async function startVoice() {
    if (voiceActive.current) return;
    inform('');
    lastSpeech.current = undefined;
    voiceActive.current = true;
    setMuted(false);
    input.current?.blur();
    setCalling(true);
    setPlaybackBlocked(false);
    setVoiceState('idle');
    try {
      await voice.current?.start();
      if (request.current) voice.current?.pauseInput();
    } catch (error) {
      if (!alive.current || !voiceActive.current) return;
      voiceActive.current = false;
      setCalling(false);
      setVoiceState('error');
      inform(error instanceof Error ? error.message : '麦克风未能开启，请检查浏览器权限。');
      voice.current?.stop();
    }
  }
  const state = pending && !firstSentence ? 'thinking' : voiceState;
  const lastReply = messages.at(-1);
  return (
    <section
      className={'copilot-panel' + (messages.length ? ' has-messages' : '') + (calling ? ' is-calling' : '')}
      role="dialog"
      aria-modal="false"
      aria-label={uiText('小舱')}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          if (calling) hangup();
          else close();
        }
      }}
    >
      <header className="copilot-header">
        <Mark />
        <h2>{uiText('小舱')}</h2>
        {calling ? (
          <span className="copilot-call-status" role="status">
            {voiceState === 'idle' ? uiText('正在开启语音') : uiText('语音通话中')}
          </span>
        ) : (messages.length > 0 || saved.previous) && (
          <button type="button" className="copilot-new" disabled={pending} onClick={switchConversation}>
            <Icon name={saved.previous ? 'history' : 'edit'} size={16} />
            {saved.previous ? uiText('返回上一段') : uiText('新对话')}
          </button>
        )}
        <button type="button" className="copilot-icon" aria-label={uiText('关闭小舱')} onClick={close}>
          <Icon name="close" size={21} />
        </button>
      </header>
      {calling && (
        <div className="copilot-voice-stage">
          {!messages.length && <Companion />}
          <div role="status">
            <strong>
              {state === 'idle' ? uiText('正在连接麦克风') :
                muted && state === 'listening' ? uiText('麦克风已静音') :
                state === 'listening' && !messages.length ? uiText('正在聆听') : uiText(labels[state])}
            </strong>
            {!messages.length && state === 'listening' && !muted && <p>{uiText('说“结束语音通话”即可挂断。')}</p>}
            {state === 'speaking' && !muted && <p>{uiText('直接开口就能打断我。')}</p>}
          </div>
          <div className="copilot-wave" aria-hidden="true" data-active={state === 'speaking' || (state === 'listening' && !muted)}>
            {[4, 7, 14, 8, 16, 18, 10, 6, 22, 40, 25, 10, 12, 14, 12, 10, 20, 40, 30, 12, 6, 10, 18, 14, 8, 14, 6, 4].map((height, i) =>
              <i key={i} style={{ height, animationDelay: -i * 0.17 + 's' }} />
            )}
          </div>
          <label className="copilot-address-mode">
            <input type="checkbox" checked={addressOnly} onChange={e => setAddressOnly(e.target.checked)} />
            {uiText('只接收以“小舱”开头的话')}
          </label>
        </div>
      )}
      <div
        ref={log}
        className="copilot-log"
        role="log"
        aria-label={uiText('小舱对话')}
        aria-live="polite"
        aria-relevant="additions text"
        onScroll={(event) => {
          const n = event.currentTarget;
          follow.current = n.scrollHeight - n.scrollTop - n.clientHeight < 64;
        }}
      >
        {!messages.length && !calling && (
          <div className="copilot-welcome">
            <Companion />
            <h3>{uiText('你好，我是小舱')}</h3>
            <p>{uiText('打字或用语音，怎么方便怎么聊。')}</p>
            <div className="copilot-ideas">
              {[uiText('聊聊今天的想法'), uiText('帮我理理思路')].map((text, index) => (
                <button
                  type="button"
                  key={text}
                  disabled={!!draft.trim()}
                  onClick={() => {
                    edit(text);
                    input.current?.focus();
                  }}
                >
                  {index === 0 ? <Icon name="chat" size={16} /> : (
                    <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
                      <path d="M4 5h1m5 0h10M4 12h1m5 0h10M4 19h1m5 0h10" />
                    </svg>
                  )}
                  {text}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((message) => (
          <article key={message.id} className={'copilot-message from-' + message.role}
            aria-label={message.role === 'user' ? uiText('你') : uiText('小舱')}>
            {message.role === 'assistant' && <Mark />}
            <div className="copilot-bubble">
              <p>{message.text}</p>
              {message.links?.length ? (
                <div className="copilot-sources" aria-label={uiText('相关会话')}>
                  {message.links.map((link, index) => (
                    <button
                      type="button"
                      key={link.sessionId + index}
                      onClick={() => openSession(link.sessionId)}
                    >
                      <Icon name="sessions" size={15} />
                      {link.label}
                      <Icon name="external" size={13} />
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            {message.status === 'stopped' && <small>{uiText('已停止等待')}</small>}
          </article>
        ))}
        {pending && firstSentence && (
          <article className="copilot-message from-assistant" aria-label={uiText('小舱')}>
            <Mark />
            <div className="copilot-bubble">
              <p>{firstSentence}</p>
            </div>
          </article>
        )}
        {pending && !firstSentence && (
          <p className="copilot-thinking" role="status">
            <span aria-hidden="true">● ● ●</span>{uiText(' 正在整理回复…')}
          </p>
        )}
        {calling && pending && (
          <button className="copilot-cancel" type="button" onClick={cancel}>
            <Icon name="stop" size={16} />{uiText('停止当前请求')}
          </button>
        )}
      </div>
      {notice && (
        <div className="copilot-notice" role="alert">
          <p>{uiText(notice)}</p>
          {calling && playbackBlocked && !pending && lastReply?.role === 'assistant' && (
            <button type="button" onClick={() => {
              inform('');
              setPlaybackBlocked(false);
              voice.current?.speak(lastReply.text);
            }}>{uiText('播放这条回复')}</button>
          )}
        </div>
      )}
      {calling && (
        <div className="copilot-call-actions">
          <button type="button" aria-pressed={muted} onClick={() => {
            voice.current?.setMuted(!muted);
            setMuted(!muted);
          }}>
            <Icon name={muted ? 'mic-off' : 'microphone'} size={21} />
            {muted ? uiText('取消静音') : uiText('静音')}
          </button>
          <button type="button" className="end" aria-label={uiText('结束语音')} onClick={hangup}>
            <Icon name="hangup" size={21} />
            {uiText('结束通话')}
          </button>
          <button type="button" onClick={stopVoice}>
            <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
              <rect x="2" y="5" width="20" height="14" rx="3" />
              <path d="M6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M8 15h8" />
            </svg>
            {uiText('转为打字')}
          </button>
        </div>
      )}
      <form
        className="copilot-composer"
        onSubmit={(event) => {
          event.preventDefault();
          if (!pending) void submit(draft);
        }}
      >
        <textarea
          ref={input}
          aria-label={uiText('给小舱发消息')}
          placeholder={uiText('想聊点什么？')}
          rows={1}
          maxLength={8000}
          value={draft}
          onChange={(event) => edit(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === 'Enter' &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing &&
              event.nativeEvent.keyCode !== 229 &&
              !event.repeat
            ) {
              event.preventDefault();
              if (!pending) void submit(draft);
            }
          }}
        />
        <div className="copilot-compose-actions">
          {!calling && (
            <button
              type="button"
              className="copilot-call"
              aria-label={uiText('开始语音通话')}
              onClick={() => void startVoice()}
            >
              <Icon name="waveform" size={18} />
              {uiText('语音通话')}
            </button>
          )}
          {calling && pending ? null : pending ? (
            <button
              type="button"
              className="copilot-send"
              aria-label={uiText('停止当前请求')}
              onClick={cancel}
            >
              <Icon name="stop" />
            </button>
          ) : (
            <button
              type="submit"
              className="copilot-send"
              aria-label={uiText('发送消息')}
              disabled={!draft.trim()}
            >
              <Icon name="arrow" />
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

function Mark() {
  return <span className="copilot-mark" aria-hidden="true"><Icon name="spark" size={19} /></span>;
}

function Companion() {
  return (
    <svg className="copilot-companion" viewBox="0 0 128 94" aria-hidden="true">
      <ellipse cx="64" cy="84" rx="40" ry="4" fill="var(--accent-soft)"/>
      <g stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round">
        <path fill="var(--street-action, var(--accent-soft))" d="M38 54C25 60 19 50 17 48C12 43 8 49 12 56C17 66 29 69 42 64M90 54C101 56 106 49 109 40C111 34 119 36 117 46C115 60 104 68 89 65"/>
        <path d="M33 48C29 29 41 12 63 12C85 12 99 29 95 48C94 55 89 60 85 63C91 69 96 72 102 69C109 65 113 72 108 76C101 83 87 81 80 72C82 78 81 85 76 85C71 85 71 80 68 74C66 70 62 70 60 74C57 80 57 85 52 85C47 85 46 78 48 72C41 81 27 83 20 76C15 71 19 65 26 69C32 72 37 69 43 63C38 59 34 55 33 48Z" fill="var(--street-action, var(--accent-soft))"/>
        <path fill="none" stroke="var(--on-accent, white)" strokeWidth="4" opacity=".74" d="M42 33Q45 24 56 21"/>
        <path d="M49 43v3m30-3v3" strokeWidth="4" stroke="var(--ink)"/>
        <path d="M59 49q5 7 10 0" fill="none" stroke="var(--ink)" strokeWidth="2.3"/>
        <path d="M42 51h5m34 0h5" strokeWidth="4" stroke="var(--copilot-shade)"/>
        <path fill="none" strokeWidth="2" d="m100 12 3-6m4 11 6-3"/>
        <path d="M17 14q1.2 8.4 8.5 9Q18 24 17 32q-1.5-8-8.5-9 7.5-1 8.5-9Z" fill="var(--copilot-spark)" stroke="var(--copilot-spark)" strokeWidth="1.4"/>
      </g>
    </svg>
  );
}
