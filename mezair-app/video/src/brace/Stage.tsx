import { useMemo } from 'react';
import { staticFile } from 'remotion';
import { useLoader } from '@react-three/fiber';
import { SVGLoader } from 'three/examples/jsm/loaders/SVGLoader.js';
import { ExtrudeGeometry } from 'three';
import { Laptop, Phone } from '../drop/Rig';
import { ease, clamp } from '../drop/transfer';
import { green, hot, muted, white, type Surface } from '../drop/screens';

// Time is in quarter notes. A single request persists through all three camera angles.
function threads({ c, box, type }: Surface, b: number) {
  const wide = b >= 10;
  const approved = b >= 9;
  box(0, 0, 2400, 1500, '#0b1020');
  for (let n = 0; n < 3; n++) box(48 + n * 44, 40, 26, 26, ['#ff655d', '#ffc14d', green][n], 13);
  if (wide) type('Mezair', 1040, 82, 57, white, 600);
  box(0, 118, 2400, 3, '#283248');
  type('Threads', 95, 286, 95, white, 700);
  type('3', 493, 285, 68, muted);
  const jobs = ['Run tests', 'Review PR', 'Fix search'];
  ['Codex', 'Claude Code', 'Cursor'].forEach((agent, i) => {
    const wait = i === 0 && b >= 5.5 && !approved;
    const color = wait ? '#ffd166' : hot;
    const y = 357 + 337 * i;
    c.save();
    c.translate(420 * (1 - ease((b - 3.91 - i * 0.11) / 0.46)), y);
    box(58, 0, 1220, 307, wait ? '#342717' : '#131d2f', 23);
    c.lineWidth = 11;
    c.strokeStyle = color;
    const start = wait ? 0 : b * 3.6 + i * 2;
    c.beginPath();
    c.arc(154, 111, 44, start, start + (wait ? 2 : 1.55) * Math.PI);
    c.stroke();
    if (wait) type('!', 142, 134, 67, color, 700);
    type(agent, 248, 142, 111, white, 700);
    type(wait ? 'Approval needed' : 'Working', 250, 245, 65, color, 600);
    if (!wait) type(jobs[i], 584, 245, 62, muted);
    c.restore();
  });
  if (wide) {
    box(1334, 118, 3, 1382, '#283248');
    type('Run tests', 1414, 295, 112, white, 700);
    box(1415, 425, 902, 430, '#151f33', 24);
    type('$ pnpm test', 1482, 560, 86, white, 600, true);
    type('Working', 1483, 754, 83, green, 600);
    box(1415, 1205, 902, 213, '#172033', 36);
    type('Ask anything…', 1484, 1330, 67, muted);
  }
}

function inbox({ c, box, type }: Surface, b: number) {
  // Reuse the companion's status bar, glass and home indicator from the Drop rig.
  box(0, 205, 1170, 2140, '#0f141c');
  type('Inbox', 60, 389, 122, white, 700);
  type('MacBook Pro', 68, 496, 62, muted);
  box(48, 588, 1074, b < 10 ? 1175 : 325, '#171d27', 52);
  if (b >= 10) {
    type('Inbox clear', 116, 793, 108, green, 700);
    return;
  }
  type('>_', 102, 770, 65, '#facc15', 700, true);
  type('Command approval', 232, 771, 82, white, 700);
  type('Codex  ·  Run tests', 106, 901, 75, '#c4cedb', 500);
  box(100, 993, 967, 192, '#0a0e16', 25);
  type('pnpm test', 156, 1113, 85, white, 500, true);
  const pressed = 1 - clamp(Math.abs(b - 9) / 0.16);
  c.textAlign = 'center';
  box(
    96 + pressed * 18,
    1256 + pressed * 8,
    515 - pressed * 36,
    172 - pressed * 16,
    pressed > 0.6 ? white : green,
    39,
  );
  type('Approve once', 354, 1364, 65 - pressed * 4, '#101621', 700);
  box(634, 1256, 435, 172, '#283242', 39);
  type('For session', 852, 1364, 61, white, 600);
  box(96, 1460, 973, 162, '#351816', 39);
  type('Decline', 583, 1563, 64, '#ff9b92', 600);
  c.textAlign = 'left';
  if (b >= 9 && b < 9.65) {
    const k = (b - 9) / 0.65;
    c.save();
    c.strokeStyle = white;
    c.lineWidth = 25 * (1 - k);
    c.globalAlpha = 1 - k;
    c.beginPath();
    const d = k * 460;
    c.roundRect(87 - d, 1247 - d, 533 + 2 * d, 190 + 2 * d, 46 + d);
    c.stroke();
    c.restore();
  }
}

export function Devices({ b }: { b: number }) {
  const close = ease((b - 8.22) / 0.7);
  const wide = b >= 10;
  const slide = ease((b - 9.91) / 0.62);
  const rack = ease((b - 5.48) / 0.52);
  const punch = Math.exp(-6 * (b % 1));
  return (
    <>
      {(b < 7 || wide) && (
        <group
          position={wide ? [-1.74, 0.52, 0] : [8.85 + 0.17 * rack, -0.01 - 1.59 * rack, 0]}
          rotation={
            wide
              ? [-0.08, 0.32 - 0.16 * slide, 0.02]
              : [-0.04, -0.28 + 0.14 * rack, 0.045 - 0.062 * rack]
          }
          scale={wide ? 0.96 - 0.19 * slide : 1.25 + 0.04 * punch + 0.27 * rack}
        >
          <Laptop t={0} paint={(s) => threads(s, b)} />
        </group>
      )}
      {b >= 7 && (
        <group
          position={
            wide
              ? [3.76, -0.17, 6.4]
              : [3.68 + 3.5 * (1 - ease((b - 6.92) / 0.41)) - 1.94 * close, -0.91 + 1.05 * close, 0]
          }
          rotation={
            wide
              ? [-0.05, -0.32, -0.067]
              : [0.11 - 0.2 * close, -0.39 + 0.24 * close, -0.09 + 0.145 * close]
          }
          scale={wide ? 0.79 - 0.18 * slide : 1.6 + 1.83 * close + 0.03 * punch}
        >
          <Phone t={0} paint={(s) => inbox(s, b)} />
        </group>
      )}
    </>
  );
}

// Extrude the three original paths. A moving strip light follows the curvature
// of the face, with a second, narrow orange reflection along the polished bevel.
function Badge({ b, trace }: { b: number; trace?: number }) {
  const svg = useLoader(SVGLoader, staticFile('mezair-mark.svg'));
  const geo = useMemo(() => {
    const g = new ExtrudeGeometry(
      svg.paths.flatMap((p) => p.toShapes()),
      {
        depth: 54,
        bevelSize: 6,
        bevelThickness: 10,
        bevelSegments: 6,
        curveSegments: 5,
      },
    );
    g.center();
    g.scale(0.01, 0.01, 0.01);
    // Mirroring the Y axis reverses winding. Use a half-turn instead.
    g.rotateX(Math.PI);
    return g;
  }, [svg]);
  const end = b >= 16;
  const t = end ? b - 16 : b - 12;
  const move = 1 - Math.pow(1 - clamp(t / 0.85), 4);
  const rush = end ? 0 : Math.pow(clamp((t - 3.22) / 0.78), 3);
  const scale =
    trace !== undefined
      ? 0.55 + 0.075 * (1 - move) - 0.014 * t
      : end
        ? 0.55 + 0.38 * (1 - move) - 0.014 * t
        : 0.56 + 0.012 * t + 0.12 * (1 - move) + rush * 4;
  return (
    <mesh
      geometry={geo}
      position={end ? [0, 1.13, 0] : [3.94 - rush * 5, 0.04, 0]}
      scale={scale}
      rotation={[
        -0.11 + 0.05 * t,
        (end ? -0.76 : 0.98) * (1 - move) + 0.23 - 0.096 * t,
        (end ? 0.08 : -0.13) * (1 - move),
      ]}
    >
      <shaderMaterial
        uniforms={{
          clock: { value: t },
          bright: { value: end ? 1 : 0 },
          trace: { value: trace ?? 2 },
        }}
        vertexShader={`
        varying vec3 N, P;
        void main(){
          P=position;
          N=normalMatrix*normal;
          gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
        }`}
        fragmentShader={`
        varying vec3 N, P;
        uniform float clock, bright, trace;
        void main(){
          vec3 n=normalize(N+vec3(.12*sin(.72*P.x+.3*P.y),.13*sin(.84*P.y+.46*P.x),0.));
          vec3 r=reflect(vec3(0.,0.,-1.),n);
          float w=.56*r.x+r.y+.086*P.x-.091*P.y+.35*sin(clock*1.6-.6);
          float light=.5+.5*cos(w*5.+.55);
          vec3 steel=mix(vec3(.016,.022,.039),vec3(.36,.44,.56),.75*pow(light,3.));
          steel+=vec3(.85,.93,1.)*(1.-smoothstep(.02,.14,abs(w-.2)));
          steel+=vec3(.85,.94,1.)*exp(-abs(w+.62)*19.);
          steel+=vec3(1.,.30,.05)*pow(1.-abs(n.z),2.);
          steel+=vec3(1.,.55,.29)*exp(-abs(w-.66)*25.);
          steel=mix(steel,vec3(.93,.95,1.)*(.68+.32*light),bright*smoothstep(.2,1.65,clock)*smoothstep(.78,.92,n.z));
          // The last light packet sweeps from the tail to the muzzle, catching
          // the bevel before it exposes the polished metal face.
          float front=trace*1.28-.15-(P.x+5.6)/11.2;
          float rim=1.-smoothstep(.76,.98,abs(n.z));
          vec3 ember=vec3(1.,.225,.028);
          steel=mix(ember*(rim*2.+.075),steel,smoothstep(-.14,.09,front));
          steel+=ember*(1.6+rim*3.)*exp(-abs(front)*32.);
          gl_FragColor=vec4(steel,1.);
          #include <colorspace_fragment>
        }`}
      />
    </mesh>
  );
}

export { Badge };
