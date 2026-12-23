import { green, hot, white } from '../drop/screens';
import { cue, smooth, snap, type Shot } from './timeline';

function Portrait({ maya, active }: { maya: boolean; active: boolean }) {
  const color = maya ? hot : '#7bd9ff';
  const skin = maya ? '#c47853' : '#ffbd87';
  const hair = maya ? '#2a1821' : '#172039';
  return (
    <div style={{ textAlign: 'center', fontSize: 43, letterSpacing: '-.034em' }}>
      <svg
        viewBox="0 0 120 120"
        width="146"
        height="146"
        style={{
          display: 'block',
          borderRadius: '50%',
          boxShadow:
            '0 0 0 7px #0b1020,0 0 0 11px ' +
            color +
            ',0 0 ' +
            (active ? 67 : 12) +
            'px ' +
            color +
            'a8',
          marginBottom: 19,
        }}
      >
        <circle cx="60" cy="60" r="60" fill={color} />
        <g transform={maya ? '' : 'translate(120 0) scale(-1 1)'}>
          {maya && <path fill={hair} d="M15 99Q22 84 19 58C12 4 83 2 92 39L102 99Z" />}
          <path fill={maya ? '#fff3df' : '#264b88'} d="M9 125Q16 92 52 89H68Q101 93 109 125" />
          <path fill={skin} d="M48 66H72V92Q61 110 48 92Z" />
          <path fill="#572c37" opacity=".4" d="M48 76L72 74V89L48 83Z" />
          <path
            fill={skin}
            d="M32 52Q33 20 65 23Q95 24 91 61Q89 85 68 85Q42 84 36 65Q22 64 25 54Q26 48 32 52Z"
          />
          <path
            fill={hair}
            d={
              maya
                ? 'M24 49Q21 16 58 14Q90 12 94 49Q76 40 72 27Q62 49 37 54Z'
                : 'M29 51Q16 32 33 20L29 12Q53 18 70 9Q98 8 96 33Q91 44 79 40L47 36L40 57L35 51Z'
            }
          />
          {!maya && <path d="M38 56Q48 68 59 65L78 65L91 60Q89 88 68 89Q43 88 38 56" fill={hair} />}
          {[56, 80].map((x) => (
            <ellipse key={x} cx={x} cy="53" rx="2.8" ry="4" fill={hair} />
          ))}
          <path
            d="M61 70Q69 76 76 69"
            stroke={white}
            strokeWidth="3.2"
            strokeLinecap="round"
            fill="none"
          />
        </g>
      </svg>
      {maya ? 'Maya' : 'You'}
    </div>
  );
}

// Shared context crosses to the recipient. The following shot is their own thread.
export function Handoff({ b, tall }: Shot) {
  const t = b - cue.swarm;
  const move = smooth((b - cue.share) / (cue.pickup - cue.share));
  const done = b >= cue.pickup;
  const accent = done ? green : hot;
  const enter = snap(t / 0.44);
  const x = tall ? 370 : 588;
  return (
    <div
      style={{
        position: 'absolute',
        width: x * 2 + 152,
        height: 236,
        top: tall ? 960 : 784,
        opacity: enter,
        transform: 'translateY(' + (1 - enter) * 92 + 'px)',
      }}
    >
      <svg width="100%" height="125" style={{ position: 'absolute', top: 13, overflow: 'visible' }}>
        <path
          d={'M76 60H' + (76 + 2 * x)}
          stroke="#55718b"
          strokeWidth="4"
          strokeDasharray="12 11"
        />
        <path
          d={'M76 60H' + (76 + 2 * x * move)}
          stroke={accent}
          strokeWidth="6"
          style={{ filter: 'drop-shadow(0 0 10px ' + accent + ')' }}
        />
      </svg>
      <div style={{ position: 'absolute', left: 3 }}>
        <Portrait maya active={!done} />
      </div>
      <div style={{ position: 'absolute', right: 3 }}>
        <Portrait maya={false} active={done} />
      </div>
      <div
        style={{
          position: 'absolute',
          left: 76 + x,
          top: 73,
          width: tall ? 480 : 632,
          transform: 'translate(-50%,-50%)',
          background: '#101a2e',
          textAlign: 'center',
          padding: '23px 12px 26px',
          borderRadius: 31,
          border: '2px solid ' + accent,
          boxShadow: '0 0 55px ' + accent + '33',
          fontSize: tall ? 52 : 64,
          letterSpacing: '-.04em',
        }}
      >
        <div style={{ fontSize: tall ? 36 : 41, color: accent, marginBottom: 5 }}>
          {done ? 'Thread picked up' : 'Shared thread'}
        </div>
        Checkout tests
      </div>
      <div
        style={{
          position: 'absolute',
          left: 76 + 2 * x * move,
          top: 73 - 125 * Math.sin(Math.PI * move),
          opacity: Math.sin(Math.PI * move) ** 0.4,
          transform: 'translate(-50%,-50%)',
          background: white,
          width: 29,
          height: 29,
          borderRadius: 50,
          boxShadow: '0 0 22px 10px ' + hot,
        }}
      />
    </div>
  );
}
