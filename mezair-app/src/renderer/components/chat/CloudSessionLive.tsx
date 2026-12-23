import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';
import { claudeTerminalLink, type CloudOutput, type CloudInput } from '../../../shared/cloud-live';

function openTerminalLink(_event: MouseEvent, link: string) {
  const url = claudeTerminalLink(link);
  if (url) window.open(url, '_blank', 'noopener,noreferrer');
}

interface Props {
  chatId: string;
  attemptId: string;
  terminal: boolean;
  grok?: boolean;
  stop?: () => void;
}

/** Intentionally separate from the recorded terminal, chat transcript and
 * polling cache. A reconnect only receives new display data from the CLI. */
export function CloudSessionLive({ chatId, attemptId, terminal, grok, stop }: Props) {
  const element = useRef<HTMLDivElement>(null);
  const [challenge, setChallenge] = useState<Extract<CloudOutput, { kind: 'device' }>>();
  const [online, setOnline] = useState(false);
  const [progress, setProgress] = useState('');
  const [sent, setSent] = useState(false);
  const sender = useRef<(v: CloudInput) => void>(() => {});
  useEffect(() => {
    const id = crypto.randomUUID();
    const api = window.mezair.syncRuntime;
    let active = true,
      connected = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let term: Terminal | undefined;
    let fit: FitAddon | undefined;
    let observer: ResizeObserver | undefined;
    const send = (msg: CloudInput) => {
      if (!connected || !active) return;
      void api
        .sendCloudLive(id, msg)
        .catch(() => false)
        .then((ok) => {
          if (!ok && active) setOnline(false);
        });
    };
    sender.current = send;
    if (terminal && element.current) {
      term = new Terminal({
        scrollback: 0,
        linkHandler: { activate: openTerminalLink },
        allowProposedApi: false,
        allowTransparency: false,
        convertEol: false,
        fontSize: 13,
        screenReaderMode: false,
      });
      fit = new FitAddon();
      term.loadAddon(fit);
      term.loadAddon(new WebLinksAddon(openTerminalLink));
      term.open(element.current);
      term.onData((data) => {
        for (let offset = 0; offset < data.length; offset += 4096)
          send({ kind: 'input', data: data.slice(offset, offset + 4096) });
      });
      term.onResize(({ cols, rows }) => send({ kind: 'resize', cols, rows }));
      observer = new ResizeObserver(() => fit?.fit());
      observer.observe(element.current);
    }
    const off = api.onCloudLive(id, (msg) => {
      if (!active) return;
      if (msg.kind === 'connected') {
        connected = true;
        setOnline(true);
        if (term) {
          fit?.fit();
          send({ kind: 'resize', cols: term.cols, rows: term.rows });
          term.focus();
        }
      } else if (msg.kind === 'disconnected' || msg.kind === 'complete') {
        connected = false;
        setOnline(false);
        setChallenge(undefined);
        term?.reset();
      } else if (msg.kind === 'device') {
        setSent(false);
        setChallenge(msg);
      } else if (msg.kind === 'progress' && grok) setProgress(msg.text);
      else if (msg.kind === 'output') term?.write(msg.data);
    });
    const open = async () => {
      if (!active) return;
      const attached = await api.openCloudLive(id, chatId, attemptId).catch(() => false);
      if (active && !attached) timer = setTimeout(() => void open(), 2000);
    };
    void open();
    return () => {
      active = false;
      sender.current = () => {};
      clearTimeout(timer);
      off();
      observer?.disconnect();
      term?.dispose();
      void api.closeCloudLive(id).catch(() => undefined);
    };
  }, [attemptId, chatId, terminal, grok]);
  if (grok)
    return progress ? (
      <section
        aria-label="Live Grok response"
        className="rounded-lg border border-border bg-bg-secondary p-3 text-sm text-text-primary"
      >
        <p className="mb-1 text-xs text-text-secondary">
          Grok Build · {online ? 'Live preview' : 'Waiting for final reply'}
        </p>
        <p className="line-clamp-6 whitespace-pre-wrap break-words">{progress.slice(-800)}</p>
      </section>
    ) : null;
  if (!terminal && !challenge) return null;
  return (
    <section
      aria-label={terminal ? 'Private Claude Code terminal' : 'Codex device sign-in'}
      className="min-w-0 rounded-lg border border-border bg-bg-secondary p-3 text-sm text-text-secondary"
    >
      {terminal ? (
        <>
          <p className="mb-2 font-medium text-text-primary">
            Claude Code · {online ? 'Private terminal connected' : 'Waiting for private terminal…'}
          </p>
          <p className="mb-2 text-xs">
            Sign in through Claude Code. Paste a return code only in this terminal. Claude Code
            handles permissions. Mezair does not save terminal input or output.
          </p>
          <div ref={element} className="h-72 min-w-0 overflow-hidden" />
        </>
      ) : (
        challenge && (
          <>
            <p className="font-medium text-text-primary">Waiting for sign-in on the worker</p>
            <p className="mt-1">
              Open{' '}
              <a
                className="underline"
                href={challenge.verificationUrl}
                target="_blank"
                rel="noreferrer"
              >
                OpenAI device sign-in
              </a>{' '}
              and enter <code className="select-all">{challenge.userCode}</code>. Use only the code
              for this session.
            </p>
            <button
              type="button"
              className="mt-2 mr-4 rounded bg-accent px-3 py-1 text-white"
              disabled={sent || !online}
              onClick={() => {
                setSent(true);
                sender.current({ kind: 'consent', approved: true });
              }}
            >
              {sent ? 'Checking sign-in…' : 'I signed in'}
            </button>
          </>
        )
      )}
      <button
        type="button"
        className="mt-2 underline"
        onClick={() => {
          if (!terminal) sender.current({ kind: 'consent', approved: false });
          stop?.();
        }}
      >
        {terminal ? 'Stop terminal' : 'Cancel sign-in'}
      </button>
    </section>
  );
}
