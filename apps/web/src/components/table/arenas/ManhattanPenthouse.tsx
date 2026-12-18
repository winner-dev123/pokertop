"use client";
import { useFrame } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { GraphicsProfile } from "@/lib/graphics";
import { mulberry32 } from "@/lib/rng";
import { drawMarble, useCanvasTexture } from "../../three/textures";
import { ArenaEnvironment, ReflectiveFloor } from "./common";

const STREET_Y = -48;
const ROOM = { x: 9, zBack: -7, zFront: 8, h: 4.2 };

const buildingVert = /* glsl */ `
  varying vec3 vWorld;
  varying vec3 vNormalW;
  varying vec3 vCenter;
  void main() {
    vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vWorld = wp.xyz;
    vCenter = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    vNormalW = normalize(mat3(modelMatrix * instanceMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;
const buildingFrag = /* glsl */ `
  uniform vec3 uFog;
  varying vec3 vWorld;
  varying vec3 vNormalW;
  varying vec3 vCenter;
  float hash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
  void main() {
    vec3 n = normalize(vNormalW);
    vec3 col;
    if (n.y > 0.5) {
      col = vec3(0.018, 0.02, 0.026);
    } else {
      float u = abs(n.x) > 0.5 ? vWorld.z : vWorld.x;
      vec2 cell = vec2(u / 2.6, (vWorld.y - ${STREET_Y.toFixed(1)}) / 3.4);
      vec2 id = floor(cell);
      vec2 f = fract(cell);
      float win = step(0.18, f.x) * step(f.x, 0.82) * step(0.22, f.y) * step(f.y, 0.86);
      float seed = vCenter.x * 0.137 + vCenter.z * 0.071;
      float h = hash(vec3(id, seed));
      float lit = step(0.6, h);
      vec3 warm = vec3(1.0, 0.76, 0.46);
      vec3 cool = vec3(0.62, 0.78, 1.0);
      vec3 lightCol = mix(warm, cool, step(0.82, hash(vec3(id.yx, seed + 3.1))));
      vec3 facade = vec3(0.022, 0.026, 0.036) + 0.012 * n.x;
      col = facade + win * (0.04 + lit * lightCol * (0.55 + 0.7 * hash(vec3(id, 9.0))));
    }
    float d = length(vWorld.xz - cameraPosition.xz);
    col = mix(col, uFog, smoothstep(70.0, 320.0, d) * 0.75);
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function Skyline({ density }: { density: number }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const count = Math.round(240 * density);
  const material = useMemo(
    () => new THREE.ShaderMaterial({ vertexShader: buildingVert, fragmentShader: buildingFrag, uniforms: { uFog: { value: new THREE.Color("#1a1830") } } }),
    [],
  );
  const geometry = useMemo(() => new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), []);
  useEffect(() => () => { material.dispose(); geometry.dispose(); }, [material, geometry]);
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const rand = mulberry32(2024);
    const o = new THREE.Object3D();
    for (let i = 0; i < count; i++) {
      // Spread over the window-facing arc (back and both sides).
      const a = -Math.PI / 2 + (rand() - 0.5) * Math.PI * 1.45;
      const r = 45 + Math.pow(rand(), 0.7) * 240;
      const w = 8 + rand() * 16;
      const d = 8 + rand() * 16;
      const h = 25 + Math.pow(rand(), 2.2) * 210 + (r < 90 ? 20 : 0);
      o.position.set(Math.cos(a) * r, STREET_Y, Math.sin(a) * r);
      o.rotation.set(0, Math.round(rand() * 3) * (Math.PI / 2) + (rand() < 0.2 ? 0.3 : 0), 0);
      o.scale.set(w, h, d);
      o.updateMatrix();
      mesh.setMatrixAt(i, o.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [count]);
  return <instancedMesh ref={ref} args={[geometry, material, count]} frustumCulled={false} />;
}

/** Head/tail-light streaks moving along avenues far below. */
function Traffic({ density, animate }: { density: number; animate: boolean }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const count = Math.round(140 * density);
  const cars = useMemo(() => {
    const rand = mulberry32(77);
    return Array.from({ length: count }, (_, i) => {
      // Two thirds run along cross-town streets (x), the rest along avenues (z), all beyond the glass.
      const alongX = i % 3 !== 0;
      const lane = Math.floor(rand() * 5);
      const dir = rand() < 0.5 ? 1 : -1;
      return {
        alongX,
        street: alongX ? -60 - lane * 48 : (lane - 2) * 64,
        dir,
        speed: 14 + rand() * 18,
        pos: rand() * 520,
        // Tail lights (red) move away from the viewer side, headlights (white) toward it.
        red: dir > 0,
      };
    });
  }, [count]);
  const material = useMemo(() => new THREE.MeshBasicMaterial({ toneMapped: false }), []);
  const geometry = useMemo(() => new THREE.BoxGeometry(1, 0.4, 0.4), []);
  useEffect(() => () => { material.dispose(); geometry.dispose(); }, [material, geometry]);
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const red = new THREE.Color(2.2, 0.25, 0.2);
    const white = new THREE.Color(2.2, 2.0, 1.6);
    cars.forEach((c, i) => mesh.setColorAt(i, c.red ? red : white));
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [cars]);
  const o = useMemo(() => new THREE.Object3D(), []);
  useFrame((_, dt) => {
    const mesh = ref.current;
    if (!mesh) return;
    const step = animate ? Math.min(dt, 0.1) : 0;
    cars.forEach((c, i) => {
      c.pos = (((c.pos + c.dir * c.speed * step) % 520) + 520) % 520;
      const lane = c.red ? 1.5 : -1.5;
      if (c.alongX) o.position.set(c.pos - 260, STREET_Y + 0.5, c.street + lane);
      else o.position.set(c.street + lane, STREET_Y + 0.5, -45 - c.pos * 0.55);
      o.rotation.set(0, c.alongX ? 0 : Math.PI / 2, 0);
      o.scale.set(7, 1, 1);
      o.updateMatrix();
      mesh.setMatrixAt(i, o.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
  });
  return <instancedMesh ref={ref} args={[geometry, material, count]} frustumCulled={false} />;
}

const rainFrag = /* glsl */ `
  uniform float uTime;
  varying vec2 vUv;
  float h(float n) { return fract(sin(n) * 43758.5453); }
  void main() {
    vec2 uv = vUv * vec2(90.0, 1.0);
    float col = floor(uv.x);
    float speed = 0.08 + h(col) * 0.22;
    float offset = h(col * 1.7);
    float phase = vUv.y * 1.3 + uTime * speed + offset;
    float y = fract(phase);
    float streak = smoothstep(0.0, 0.015, y) * (1.0 - smoothstep(0.015, 0.22, y));
    float x = fract(uv.x);
    float width = smoothstep(0.42, 0.5, x) * (1.0 - smoothstep(0.5, 0.58, x));
    float lit = step(0.6, h(col * 3.1 + floor(phase)));
    float a = streak * width * lit * 0.32;
    vec2 g = vUv * vec2(160.0, 38.0);
    vec2 id = floor(g);
    vec2 f = fract(g) - 0.5;
    float drop = step(0.94, h(id.x * 13.0 + id.y * 71.0)) * (1.0 - smoothstep(0.1, 0.2, length(f * vec2(1.0, 2.2))));
    a += drop * 0.18;
    gl_FragColor = vec4(vec3(0.78, 0.84, 0.92), a);
  }
`;

function RainGlass({ width, height, position, rotationY = 0, animate }: { width: number; height: number; position: [number, number, number]; rotationY?: number; animate: boolean }) {
  const material = useMemo(
    () => new THREE.ShaderMaterial({
      vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
      fragmentShader: rainFrag,
      uniforms: { uTime: { value: 0 } },
      transparent: true,
      depthWrite: false,
    }),
    [],
  );
  useEffect(() => () => material.dispose(), [material]);
  useFrame((_, dt) => {
    if (animate) material.uniforms.uTime!.value += Math.min(dt, 0.1);
  });
  return (
    <mesh position={position} rotation={[0, rotationY, 0]} material={material} renderOrder={3}>
      <planeGeometry args={[width, height]} />
    </mesh>
  );
}

function Sky() {
  const material = useMemo(
    () => new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      vertexShader: "varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
      fragmentShader: `varying vec3 vP; void main(){ float h = normalize(vP).y; vec3 top = vec3(0.012,0.016,0.03); vec3 glow = vec3(0.16,0.11,0.2); vec3 c = mix(glow, top, smoothstep(-0.05, 0.35, h)); gl_FragColor = vec4(c,1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    }),
    [],
  );
  useEffect(() => () => material.dispose(), [material]);
  return (
    <mesh material={material}>
      <sphereGeometry args={[600, 32, 16]} />
    </mesh>
  );
}

function WindowWall({ width, position, rotationY, accent }: { width: number; position: [number, number, number]; rotationY: number; accent: string }) {
  const mullions = Math.round(width / 2.4);
  return (
    <group position={position} rotation={[0, rotationY, 0]}>
      <mesh position={[0, ROOM.h / 2, 0]}>
        <planeGeometry args={[width, ROOM.h]} />
        <meshStandardMaterial color="#0a1220" transparent opacity={0.12} roughness={0.05} metalness={0.9} depthWrite={false} />
      </mesh>
      {Array.from({ length: mullions + 1 }, (_, i) => (
        <mesh key={i} position={[-width / 2 + (i * width) / mullions, ROOM.h / 2, 0.02]}>
          <boxGeometry args={[0.06, ROOM.h, 0.08]} />
          <meshStandardMaterial color="#0d0f13" roughness={0.4} metalness={0.8} />
        </mesh>
      ))}
      <mesh position={[0, 0.03, 0.06]}>
        <boxGeometry args={[width, 0.06, 0.05]} />
        <meshStandardMaterial color={accent} roughness={0.3} metalness={1} />
      </mesh>
    </group>
  );
}

export function ManhattanPenthouse({ profile, accent, keyColor, ambient, animate }: { profile: GraphicsProfile; accent: string; keyColor: string; ambient: number; animate: boolean }) {
  const marble = useCanvasTexture("marble", 1024, 1024, drawMarble, { repeat: [6, 6] });
  return (
    <group>
      <Sky />
      <Skyline density={profile.skylineDensity} />
      <Traffic density={profile.skylineDensity} animate={animate} />
      <fog attach="fog" args={["#0b0c14", 30, 420]} />

      <ReflectiveFloor size={[ROOM.x * 2, ROOM.zFront - ROOM.zBack]} map={marble} resolution={profile.reflectorResolution} color="#9a9aa0" mirror={0.5} roughness={0.55} />
      {/* Ceiling with recessed cove light */}
      <mesh position={[0, ROOM.h, 0.5]} rotation={[Math.PI / 2, 0, 0]}>
        <planeGeometry args={[ROOM.x * 2, ROOM.zFront - ROOM.zBack]} />
        <meshStandardMaterial color="#0c0d10" roughness={0.9} />
      </mesh>
      {[-1, 1].map((s) => (
        <mesh key={s} position={[s * (ROOM.x - 0.4), ROOM.h - 0.04, 0.5]}>
          <boxGeometry args={[0.05, 0.02, ROOM.zFront - ROOM.zBack - 1]} />
          <meshBasicMaterial color="#ffd9a8" toneMapped={false} />
        </mesh>
      ))}
      {/* Floor-to-ceiling glass on three sides */}
      <WindowWall width={ROOM.x * 2} position={[0, 0, ROOM.zBack]} rotationY={0} accent={accent} />
      <WindowWall width={ROOM.zFront - ROOM.zBack} position={[-ROOM.x, 0, 0.5]} rotationY={Math.PI / 2} accent={accent} />
      <WindowWall width={ROOM.zFront - ROOM.zBack} position={[ROOM.x, 0, 0.5]} rotationY={-Math.PI / 2} accent={accent} />
      <RainGlass width={ROOM.x * 2} height={ROOM.h} position={[0, ROOM.h / 2, ROOM.zBack + 0.05]} animate={animate} />
      <RainGlass width={ROOM.zFront - ROOM.zBack} height={ROOM.h} position={[-ROOM.x + 0.05, ROOM.h / 2, 0.5]} rotationY={Math.PI / 2} animate={animate} />
      <RainGlass width={ROOM.zFront - ROOM.zBack} height={ROOM.h} position={[ROOM.x - 0.05, ROOM.h / 2, 0.5]} rotationY={-Math.PI / 2} animate={animate} />
      {/* Back wall with a backlit bar */}
      <mesh position={[0, ROOM.h / 2, ROOM.zFront]} rotation={[0, Math.PI, 0]}>
        <planeGeometry args={[ROOM.x * 2, ROOM.h]} />
        <meshStandardMaterial color="#121317" roughness={0.8} />
      </mesh>
      <mesh position={[0, 0.55, ROOM.zFront - 0.6]} castShadow receiveShadow>
        <boxGeometry args={[5, 1.1, 0.7]} />
        <meshStandardMaterial color="#0f1013" roughness={0.3} metalness={0.4} />
      </mesh>
      <mesh position={[0, 1.12, ROOM.zFront - 0.6]}>
        <boxGeometry args={[5.05, 0.04, 0.75]} />
        <meshStandardMaterial color={accent} roughness={0.25} metalness={1} />
      </mesh>
      <mesh position={[0, 2.2, ROOM.zFront - 0.05]}>
        <planeGeometry args={[4.6, 1.2]} />
        <meshBasicMaterial color="#3a2a18" toneMapped={false} />
      </mesh>
      {/* Pendant above the table */}
      <group position={[0, 2.75, 0]}>
        <mesh rotation={[Math.PI / 2, 0, 0]}>
          <torusGeometry args={[0.9, 0.025, 12, 96]} />
          <meshStandardMaterial color={accent} roughness={0.25} metalness={1} emissive={keyColor} emissiveIntensity={0.25} />
        </mesh>
        <mesh rotation={[Math.PI / 2, 0, 0]} position={[0, -0.02, 0]}>
          <torusGeometry args={[0.9, 0.008, 8, 96]} />
          <meshBasicMaterial color="#ffe6c4" toneMapped={false} />
        </mesh>
        {[-1, 1].map((s) => (
          <mesh key={s} position={[s * 0.9, 0.7, 0]}>
            <cylinderGeometry args={[0.004, 0.004, 1.4, 6]} />
            <meshStandardMaterial color="#222" metalness={0.8} roughness={0.4} />
          </mesh>
        ))}
      </group>

      <hemisphereLight args={["#2a3350", "#050506", ambient * 1.2]} />
      <ambientLight intensity={ambient * 0.4} color="#a9b6d6" />
      <spotLight position={[0, 3.6, 0.3]} angle={0.75} penumbra={0.7} intensity={38} distance={9} color={keyColor}
        castShadow={profile.shadows} shadow-mapSize={[profile.shadowMapSize, profile.shadowMapSize]} shadow-bias={-0.0004} />
      <pointLight position={[0, 2.2, ROOM.zFront - 0.5]} intensity={6} distance={6} color="#ffb877" />
      <pointLight position={[-ROOM.x + 1.5, 2.6, -4]} intensity={4} distance={8} color="#5a6fb8" />
      <pointLight position={[ROOM.x - 1.5, 2.6, -4]} intensity={4} distance={8} color="#5a6fb8" />
      {profile.reflectorResolution > 0 && <ArenaEnvironment key1={keyColor} accent={accent} />}
    </group>
  );
}
