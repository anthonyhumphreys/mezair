import React from 'react';
import { AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { loadFont } from '@remotion/google-fonts/IBMPlexSans';
import { MezairMotionMark } from './components/MezairMotionMark';

const { fontFamily } = loadFont('normal', { weights: ['400', '600', '700'], subsets: ['latin'] });
export const MEZAIR_LOGO_SPLASH_DURATION = 180;

const arrive = Easing.bezier(0.16, 1, 0.3, 1);

const reveal = (t: number, start: number, end: number) =>
  interpolate(t, [start, end], [0, 1], {
    easing: arrive,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

export const MezairLogoSplash: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const word = reveal(t, 3.35, 4.15);
  const phonetic = reveal(t, 3.75, 4.45);
  return (
    <AbsoluteFill
      style={{
        background: '#171717',
        color: '#f8f7f4',
        justifyContent: 'center',
        alignItems: 'center',
        fontFamily,
      }}
    >
      <MezairMotionMark size={390} />
      <div
        style={{
          marginTop: 32,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 18,
        }}
      >
        <div
          style={{
            fontSize: 82,
            fontWeight: 700,
            letterSpacing: '-0.03em',
            lineHeight: 1,
            opacity: word,
            transform: `translateY(${(1 - word) * 12}px)`,
          }}
        >
          mezair
        </div>
        <div
          style={{
            color: '#c7c6c2',
            fontSize: 22,
            fontFamily: 'ui-monospace, monospace',
            letterSpacing: '0.08em',
            opacity: phonetic,
            transform: `translateY(${(1 - phonetic) * 8}px)`,
          }}
        >
          may-ZAIR
        </div>
      </div>
    </AbsoluteFill>
  );
};
