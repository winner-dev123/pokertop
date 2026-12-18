"use client";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { GraphicsProfile } from "@/lib/graphics";
import { mulberry32 } from "@/lib/rng";
import { drawBrick, drawConcrete, useCanvasTexture } from "../../three/textures";
import { ArenaEnvironment, ReflectiveFloor } from "./common";

const ROOM = { x: 7, zBack: -6, zFront: 7, h: 3.4 };

function Fan({ position, rotationY, speed, animate }: { position: [number, number, number]; rotationY: number; speed: number; animate: boolean }) {
  const blades = useRef<THREE.Group>(null);
  useFrame((_, dt) => {
    if (blades.current && animate) blades.current.rotation.z += speed * Math.min(dt, 0.1);
  });
  return (
    <group position={position} rotation={[0, rotationY, 0]}>
      <mesh position={[0, 0, -0.06]}>
        <circleGeometry args={[0.55, 32]} />
        <meshBasicMaterial color="#5a2d0c" toneMapped={false} />
      </mesh>
      <mesh>
        <torusGeometry args={[0.58, 0.05, 10, 40]} />
        <meshStandardMaterial color="#26221f" roughness={0.6} metalness={0.6} />
      </mesh>
      <group ref={blades}>
        {Array.from({ length: 5 }, (_, i) => (
          <mesh key={i} rotation={[0, 0.35, (i * Math.PI * 2) / 5]} position={[0, 0, 0]}>
            <boxGeometry args={[0.12, 1.0, 0.01]} />
            <meshStandardMaterial color="#1a1715" roughness={0.7} metalness={0.4} />
          </mesh>
        ))}
        <mesh rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[0.08, 0.08, 0.06, 16]} />
          <meshStandardMaterial color="#2c2724" roughness={0.5} metalness={0.7} />
        </mesh>
      </group>
      {[-1, 1].map((s) => (
        <mesh key={s} position={[0, s * 0.3, 0.03]}>
          <boxGeometry args={[1.2, 0.025, 0.02]} />
          <meshStandardMaterial color="#26221f" roughness={0.6} metalness={0.6} />
        </mesh>
      ))}
    </group>
  );
}

/** Additive cone fading downward and toward its edges — a cheap volumetric light shaft. */
function LightShaft({ color, height, radius }: { color: string; height: number; radius: number }) {
  const material = useMemo(
    () => new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: { uColor: { value: new THREE.Color(color) } },
      vertexShader: `varying float vY; varying vec3 vN; varying vec3 vV;
        void main(){ vY = uv.y; vec4 mv = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform vec3 uColor; varying float vY; varying vec3 vN; varying vec3 vV;
        void main(){ float edge = pow(abs(dot(vN, vV)), 1.6); float a = edge * vY * 0.07; gl_FragColor = vec4(uColor * a, a); }`,
    }),
    [color],
  );
  useEffect(() => () => material.dispose(), [material]);
  return (
    <mesh material={material} position={[0, -height / 2, 0]}>
      <cylinderGeometry args={[0.12, radius, height, 48, 1, true]} />
    </mesh>
  );
}

function Dust({ count, animate }: { count: number; animate: boolean }) {
  const ref = useRef<THREE.Points>(null);
  const geometry = useMemo(() => {
    const rand = mulberry32(31);
    const pos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const r = Math.sqrt(rand()) * 1.6;
      const a = rand() * Math.PI * 2;
      pos[i * 3] = Math.cos(a) * r;
      pos[i * 3 + 1] = 0.8 + rand() * 2.4;
      pos[i * 3 + 2] = Math.sin(a) * r;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    return g;
  }, [count]);
  const material = useMemo(() => new THREE.PointsMaterial({ color: "#ffcf9a", size: 0.012, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending }), []);
  useEffect(() => () => { geometry.dispose(); material.dispose(); }, [geometry, material]);
  useFrame((state) => {
    if (ref.current && animate) {
      ref.current.rotation.y = state.clock.elapsedTime * 0.015;
      ref.current.position.y = Math.sin(state.clock.elapsedTime * 0.2) * 0.05;
    }
  });
  return <points ref={ref} geometry={geometry} material={material} />;
}

export function TheUnderground({ profile, accent, keyColor, ambient, animate }: { profile: GraphicsProfile; accent: string; keyColor: string; ambient: number; animate: boolean }) {
  const concrete = useCanvasTexture("concrete", 512, 512, drawConcrete, { repeat: [5, 5] });
  const brickBack = useCanvasTexture("brick-back", 512, 512, drawBrick, { repeat: [5, 1.6] });
  const brickSide = useCanvasTexture("brick-side", 512, 512, drawBrick, { repeat: [5, 1.6] });
  const width = ROOM.x * 2;
  const depth = ROOM.zFront - ROOM.zBack;
  return (
    <group>
      <color attach="background" args={["#070504"]} />
      <fogExp2 attach="fog" args={["#140d08", 0.045]} />
      <group position={[0, 0, (ROOM.zFront + ROOM.zBack) / 2]}>
        <ReflectiveFloor size={[width, depth]} map={concrete} resolution={profile.reflectorResolution ? profile.reflectorResolution / 2 : 0} color="#6f6a64" mirror={0.18} roughness={0.85} />
      </group>
      {/* Brick walls */}
      <mesh position={[0, ROOM.h / 2, ROOM.zBack]} receiveShadow>
        <planeGeometry args={[width, ROOM.h]} />
        <meshStandardMaterial map={brickBack} roughness={0.9} />
      </mesh>
      <mesh position={[-ROOM.x, ROOM.h / 2, 0.5]} rotation={[0, Math.PI / 2, 0]} receiveShadow>
        <planeGeometry args={[depth, ROOM.h]} />
        <meshStandardMaterial map={brickSide} roughness={0.9} />
      </mesh>
      <mesh position={[ROOM.x, ROOM.h / 2, 0.5]} rotation={[0, -Math.PI / 2, 0]} receiveShadow>
        <planeGeometry args={[depth, ROOM.h]} />
        <meshStandardMaterial map={brickSide} roughness={0.9} />
      </mesh>
      <mesh position={[0, ROOM.h / 2, ROOM.zFront]} rotation={[0, Math.PI, 0]}>
        <planeGeometry args={[width, ROOM.h]} />
        <meshStandardMaterial color="#1a1512" roughness={0.95} />
      </mesh>
      {/* Concrete ceiling with exposed pipes and ducts */}
      <mesh position={[0, ROOM.h, 0.5]} rotation={[Math.PI / 2, 0, 0]}>
        <planeGeometry args={[width, depth]} />
        <meshStandardMaterial map={concrete} color="#4a4744" roughness={0.95} />
      </mesh>
      {[-2.4, -1.9, 2.1].map((z, i) => (
        <mesh key={z} position={[0, ROOM.h - 0.18 - i * 0.05, z]} rotation={[0, 0, Math.PI / 2]}>
          <cylinderGeometry args={[0.06 + i * 0.02, 0.06 + i * 0.02, width, 16]} />
          <meshStandardMaterial color={i === 2 ? accent : "#2b2926"} roughness={0.45} metalness={0.8} />
        </mesh>
      ))}
      <mesh position={[3.2, ROOM.h - 0.3, 0.5]}>
        <boxGeometry args={[0.6, 0.35, depth]} />
        <meshStandardMaterial color="#34312e" roughness={0.6} metalness={0.6} />
      </mesh>
      {/* Ventilation fans */}
      <Fan position={[-2.6, 2.3, ROOM.zBack + 0.08]} rotationY={0} speed={2.2} animate={animate} />
      <Fan position={[2.6, 2.3, ROOM.zBack + 0.08]} rotationY={0} speed={-1.7} animate={animate} />
      <Fan position={[-ROOM.x + 0.08, 2.3, -1]} rotationY={Math.PI / 2} speed={1.4} animate={animate} />
      {/* Industrial lamp over the table */}
      <group position={[0, 2.55, 0]}>
        <mesh position={[0, 0.45, 0]}>
          <cylinderGeometry args={[0.008, 0.008, 0.9, 6]} />
          <meshStandardMaterial color="#111" />
        </mesh>
        <mesh>
          <coneGeometry args={[0.38, 0.28, 32, 1, true]} />
          <meshStandardMaterial color="#1c1916" roughness={0.5} metalness={0.7} side={THREE.DoubleSide} />
        </mesh>
        <mesh position={[0, -0.08, 0]}>
          <sphereGeometry args={[0.07, 16, 12]} />
          <meshBasicMaterial color="#ffd8a0" toneMapped={false} />
        </mesh>
        <LightShaft color={keyColor} height={2.4} radius={1.7} />
      </group>
      {/* Wall sconces */}
      {[-4.5, 4.5].map((x) => (
        <group key={x} position={[x, 2.1, ROOM.zBack + 0.1]}>
          <mesh>
            <sphereGeometry args={[0.05, 12, 8]} />
            <meshBasicMaterial color="#ffb36b" toneMapped={false} />
          </mesh>
          <pointLight intensity={1.6} distance={4} color={accent} />
        </group>
      ))}
      <Dust count={profile.avatarDetail === "high" ? 420 : 140} animate={animate} />

      <ambientLight intensity={ambient * 0.8} color="#ffd2a8" />
      <hemisphereLight args={["#8a6a4a", "#140d08", 0.8]} />
      <ArenaEnvironment key1={keyColor} accent={accent} intensity={0.7} />
      <spotLight position={[0, 2.45, 0]} angle={0.62} penumbra={0.55} intensity={42} distance={7} decay={2} color={keyColor}
        castShadow={profile.shadows} shadow-mapSize={[profile.shadowMapSize, profile.shadowMapSize]} shadow-bias={-0.0004} />
      <pointLight position={[0, 1.8, ROOM.zFront - 1]} intensity={3} distance={8} color="#8a6440" />
    </group>
  );
}
