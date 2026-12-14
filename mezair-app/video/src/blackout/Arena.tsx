import { useEffect, useMemo } from 'react';
import { useLoader } from '@react-three/fiber';
import { staticFile } from 'remotion';
import * as T from 'three';
import { ease } from '../drop/transfer';
import { proof } from './replay';
import { surface } from '../drop/screens';

const tau = 2 * Math.PI;
const ice = '#75dcff',
  fire = '#ff7338';
const hash = (n: number) => {
  const x = Math.sin(n * 523.287 + 123) * 7351.54;
  return x - Math.floor(x);
};
type Scene = { b: number; hit: number };

// Pitched arena seating above a standing pit. One point sprite per receiver.
// Keep the hot core and its soft falloff in the same perspective-correct sprite.
function Lights({ b, hit }: Scene) {
  const cloud = useMemo(() => {
    const pos = [],
      data = [];
    for (let i = 0; i < proof.count; i++) {
      const row = Math.floor(i / 256),
        col = i % 256,
        pitch = row >= 32;
      const angle = (tau * (col + hash(i) * 0.85)) / 256;
      const radius = pitch
        ? 7.35 + (row - 32) * 0.112
        : Math.sqrt(5 + row * 1.31 + hash(i + 3) * 1.1);
      const h = pitch ? 0.36 + (row - 32) * 0.105 : 0;
      pos.push(radius * 1.07 * Math.cos(angle), h + 0.16 * hash(i + 7), radius * Math.sin(angle));
      data.push(radius, angle, hash(i + 34));
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    geo.setAttribute('seed', new T.Float32BufferAttribute(data, 3));
    const mat = new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
      uniforms: { b: { value: 0 }, hit: { value: 0 } },
      vertexShader: `
        attribute vec3 seed;
        uniform float b,hit;
        varying vec3 light;
        void main(){
          float wave=sin(2.9*seed.x-12.566*b+2.*seed.y);
          float chase=sin(7.*seed.y+5.*b+0.21*seed.x);
          float heat=smoothstep(-0.1,0.99,wave)*0.58+0.34*hit+0.14;
          float flicker=0.44+0.56*seed.z;
          vec3 cold=vec3(.16,.63,1.);
          vec3 warm=vec3(1.,.23,.038);
          float switcher=smoothstep(-.04,.21,chase);
          if(b<3.)switcher*=0.26;
          if(b>=56.&&b<57.)switcher=1.-smoothstep(0.,1.,(b-56.)*15.-seed.x);
          if(b>=60.)switcher=0.5+0.5*sin(seed.x*1.6-6.*b);
          light=mix(cold,warm,switcher)*heat*flicker;
          if(b>=43.&&b<44.&&seed.y<1.571)light*=0.008;
          vec3 p=position;
          p.y+=.041*sin(b*25.13+seed.z*22.);
          vec4 view=modelViewMatrix*vec4(p,1.);
          gl_Position=projectionMatrix*view;
          gl_PointSize=clamp((0.24+0.12*heat)*projectionMatrix[1][1]*1080./max(.1,-view.z),2.,150.);
        }`,
      fragmentShader: `
        varying vec3 light;
        void main(){
          float r=length(gl_PointCoord-0.5);
          float core=1.-smoothstep(.035,.107,r);
          float glow=exp(-10.5*r)*(1.-smoothstep(.31,.5,r));
          gl_FragColor=vec4(light*(1.83*core+0.44*glow)+vec3(.29*core*max(light.x,light.z)),1.);
        }`,
    });
    return new T.Points(geo, mat);
  }, []);
  useEffect(
    () => () => {
      cloud.geometry.dispose();
      cloud.material.dispose();
    },
    [cloud],
  );
  cloud.material.uniforms.b.value = b;
  cloud.material.uniforms.hit.value = hit;
  return <primitive object={cloud} />;
}

function Beam({ b, hit, i }: { b: number; hit: number; i: number }) {
  const warm = i % 3 === 0;
  const a = (i * tau) / 24;
  const tilt = 0.88 + 0.47 * Math.sin(3 * b + a * 4) + 0.08 * hit;
  const yaw = a + Math.cos(b * 3.5 + (i % 2) * 3.14) * 0.64;
  const length = 10.3;
  const r = 1.83;
  return (
    <group position={[r * Math.sin(a), 0.51, r * Math.cos(a)]} rotation-y={yaw}>
      <group rotation-x={tilt}>
        <mesh position-y={length / 2}>
          <cylinderGeometry args={[0.34, 0.024, length, 10, 1, true]} />
          <shaderMaterial
            transparent
            depthWrite={false}
            blending={T.AdditiveBlending}
            uniforms={{
              tint: { value: warm ? new T.Vector3(1, 0.32, 0.08) : new T.Vector3(0.28, 0.68, 1) },
              power: { value: 0.18 + 0.21 * hit },
            }}
            vertexShader="varying vec2 v;void main(){v=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}"
            fragmentShader="uniform vec3 tint;uniform float power;varying vec2 v;void main(){gl_FragColor=vec4(tint*power*pow(1.-v.y,1.6),1.);}"
          />
        </mesh>
        <mesh position-y={4.37}>
          <cylinderGeometry args={[0.018, 0.012, 8.74, 6]} />
          <meshBasicMaterial
            transparent
            opacity={i % 2 === 0 ? 0.53 : 0.19}
            color={warm ? fire : ice}
            blending={T.AdditiveBlending}
            depthWrite={false}
          />
        </mesh>
      </group>
    </group>
  );
}

function Beacon({ b, hit }: Scene) {
  const source = useLoader(T.TextureLoader, staticFile('mezair-mark.svg'));
  const logo = useMemo(() => {
    const panel = surface(1216, 800);
    panel.c.drawImage(source.image, 0, 0, 1216, 800);
    return panel.tex;
  }, [source]);
  useEffect(() => () => logo.dispose(), [logo]);
  return (
    <>
      <mesh position-y={0.19}>
        <cylinderGeometry args={[2, 2.1, 0.51, 96]} />
        <meshStandardMaterial color="#161c28" roughness={0.22} metalness={0.68} />
      </mesh>
      {Array.from({ length: 6 }, (_, i) => (
        <mesh key={i} rotation-x={Math.PI / 2} position-y={0.48 + i * 0.033}>
          <torusGeometry args={[1.99 - i * 0.086, 0.014, 8, 128]} />
          <meshBasicMaterial color={i % 2 ? ice : '#f8fbff'} />
        </mesh>
      ))}
      <group position-y={2.46 + hit * 0.08} rotation-y={-b * 0.75}>
        {[0, 1, 2].map((i) => (
          <group key={i} rotation-y={(i * tau) / 3}>
            <mesh position-z={0.79}>
              <boxGeometry args={[2.78, 1.82, 0.04]} />
              <meshBasicMaterial color="#07111c" />
            </mesh>
            <mesh position-z={0.819}>
              <planeGeometry args={[1.78, 1.17]} />
              <shaderMaterial
                transparent
                uniforms={{ mark: { value: logo } }}
                vertexShader="varying vec2 v;void main(){v=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}"
                fragmentShader="uniform sampler2D mark;varying vec2 v;void main(){gl_FragColor=vec4(0.89,0.98,1.,texture2D(mark,v).a);}"
              />
            </mesh>
          </group>
        ))}
      </group>
      {b >= 58 && b < 60 && (
        <group rotation-x={-Math.PI / 2} position-y={3.54}>
          <mesh rotation-z={-b * 0.49}>
            <circleGeometry args={[1.74, 96]} />
            <meshBasicMaterial color="#050d1d" />
          </mesh>
          <mesh position-z={0.01} rotation-z={-b * 0.49}>
            <planeGeometry args={[2.6, 1.71]} />
            <shaderMaterial
              transparent
              uniforms={{ mark: { value: logo } }}
              vertexShader="varying vec2 v;void main(){v=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}"
              fragmentShader="uniform sampler2D mark;varying vec2 v;void main(){gl_FragColor=vec4(0.89,0.98,1.,texture2D(mark,v).a);}"
            />
          </mesh>
        </group>
      )}
      {[1.42, 3.52].map((y) => (
        <mesh key={y} rotation-x={Math.PI / 2} position-y={y}>
          <torusGeometry args={[1.79, 0.032, 8, 96]} />
          <meshBasicMaterial color={ice} />
        </mesh>
      ))}
      {Array.from({ length: 24 }, (_, i) => (
        <Beam b={b} hit={hit} i={i} key={i} />
      ))}
    </>
  );
}

export function Arena({ b, hit }: Scene) {
  const opening = b < 3;
  const wide = opening ? ease(b / 2.85) : ease((b - 56) / 2);
  const aerial = (b >= 58 && b < 60) || (b >= 43 && b < 44);
  const pitch = aerial
    ? 1.38 + 0.12 * Math.sin(b * 2)
    : opening
      ? 0.34 + 0.37 * wide
      : b >= 60
        ? 0.22 + ease((b - 60) / 2) * 0.32
        : 0.49 - 0.16 * wide;
  const scale = aerial
    ? 1.01 - 0.32 * ease((b - 58) / 2)
    : opening
      ? 1.55 - 0.74 * wide
      : b >= 60
        ? 1.52 - 0.76 * ease((b - 60) / 2)
        : 0.78 + 0.37 * wide;
  return (
    <group
      position={[0, opening ? -1.91 : -1.09, 0]}
      rotation={[pitch, 0, aerial ? 0.09 : 0.015 * Math.sin(3 * b)]}
      scale={scale * (1 + 0.016 * hit)}
    >
      <group rotation-y={b * 0.49}>
        <Lights b={b} hit={hit} />
        <Beacon b={b} hit={hit} />
        {Array.from({ length: 6 }, (_, i) => (
          <mesh key={i} position-y={0.29 + i * 0.663} rotation-x={Math.PI / 2} scale={[1.07, 1, 1]}>
            <torusGeometry args={[7.2 + i * 0.705, 0.014, 6, 192]} />
            <meshBasicMaterial color={i % 2 === 0 ? '#283856' : '#35506b'} />
          </mesh>
        ))}
        <pointLight position={[0, 2, 0]} intensity={65} color={ice} />
      </group>
    </group>
  );
}
