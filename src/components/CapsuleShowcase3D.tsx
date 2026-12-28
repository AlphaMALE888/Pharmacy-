import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { probeWebGlOnce } from '../lib/webglSupport';
import { CapsuleFallbackIllustration } from './CapsuleFallbackIllustration';

interface CapsuleShowcase3DProps {
  className?: string;
}

const DEFAULT_CAMERA_POS = new THREE.Vector3(3.45, 2.38, 5.45);
const DEFAULT_TARGET = new THREE.Vector3(0.08, 0.88, 0.12);

const _tmpVec = new THREE.Vector3();

function drawPaperGrain(ctx: CanvasRenderingContext2D, w: number, h: number, baseHex: string, seedStart: number) {
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, w, h);
  let seed = seedStart;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  const count = Math.floor((w * h) / 60);
  for (let i = 0; i < count; i++) {
    const x = rand() * w;
    const y = rand() * h;
    const alpha = 0.012 + rand() * 0.022;
    ctx.fillStyle = rand() > 0.5 ? `rgba(20,58,46,${alpha})` : `rgba(140,132,115,${alpha * 1.4})`;
    ctx.fillRect(x, y, 1.5, 1.5);
  }
}

/**
 * Crisp high-resolution carton front texture with plain unbranded "Sample" label.
 * No fake brand names, dosages, licence numbers, barcodes, or prices.
 */
function createCartonFrontTexture(): THREE.CanvasTexture {
  const w = 1024;
  const h = 1280;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  drawPaperGrain(ctx, w, h, '#FFFFFF', 1337);

  // Subtle top fold crease
  ctx.fillStyle = 'rgba(20,58,46,0.06)';
  ctx.fillRect(0, 38, w, 3);
  ctx.fillStyle = 'rgba(255,255,255,0.6)';
  ctx.fillRect(0, 41, w, 2);

  // Delicate border vignette for realistic printed-board edge shading
  const edgeGrad = ctx.createLinearGradient(0, 0, w, 0);
  edgeGrad.addColorStop(0, 'rgba(20,58,46,0.07)');
  edgeGrad.addColorStop(0.06, 'rgba(20,58,46,0)');
  edgeGrad.addColorStop(0.94, 'rgba(20,58,46,0)');
  edgeGrad.addColorStop(1, 'rgba(20,58,46,0.08)');
  ctx.fillStyle = edgeGrad;
  ctx.fillRect(0, 0, w, h);

  // Plain unbranded "Sample" serif mark
  ctx.fillStyle = '#143A2E';
  ctx.font = '500 132px Georgia, "Times New Roman", serif';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('Sample', 96, 360);

  // Minimal abstract unbranded rules (no fake dosage/copy)
  ctx.fillStyle = '#C9C3B4';
  ctx.fillRect(98, 422, 340, 14);
  ctx.fillStyle = '#DDD7C8';
  ctx.fillRect(98, 462, 210, 10);

  // Minimal pharmaceutical cross mark in muted emerald
  ctx.fillStyle = '#0E6F56';
  ctx.fillRect(w - 196, 152, 26, 86);
  ctx.fillRect(w - 226, 182, 86, 26);

  // Emerald trim line above forest band
  ctx.fillStyle = '#0E6F56';
  ctx.fillRect(0, 740, w, 20);

  // Deep forest green lower collar band
  const bandGrad = ctx.createLinearGradient(0, 760, w, 1010);
  bandGrad.addColorStop(0, '#143A2E');
  bandGrad.addColorStop(1, '#0F2E24');
  ctx.fillStyle = bandGrad;
  ctx.fillRect(0, 760, w, 260);

  // Subtle ivory accent rule inside band
  ctx.fillStyle = 'rgba(250,249,246,0.35)';
  ctx.fillRect(96, 878, 190, 6);
  ctx.fillStyle = 'rgba(250,249,246,0.18)';
  ctx.fillRect(96, 904, 120, 4);

  // Subtle bottom tuck shading
  const botGrad = ctx.createLinearGradient(0, h - 120, 0, h);
  botGrad.addColorStop(0, 'rgba(20,58,46,0)');
  botGrad.addColorStop(1, 'rgba(20,58,46,0.06)');
  ctx.fillStyle = botGrad;
  ctx.fillRect(0, h - 120, w, 120);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createCartonSideTexture(): THREE.CanvasTexture {
  const w = 512;
  const h = 1280;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  drawPaperGrain(ctx, w, h, '#CBC4B5', 2025);

  ctx.fillStyle = '#084938';
  ctx.fillRect(0, 740, w, 20);

  ctx.fillStyle = '#0A1D17';
  ctx.fillRect(0, 760, w, 260);

  // Subtle vertical crease vignette near the front corner
  const sideShade = ctx.createLinearGradient(0, 0, w, 0);
  sideShade.addColorStop(0, 'rgba(10,29,23,0.06)');
  sideShade.addColorStop(0.18, 'rgba(10,29,23,0)');
  sideShade.addColorStop(1, 'rgba(10,29,23,0.10)');
  ctx.fillStyle = sideShade;
  ctx.fillRect(0, 0, w, h);

  // Side glue flap crease highlight
  ctx.fillStyle = 'rgba(20,58,46,0.12)';
  ctx.fillRect(0, 38, w, 3);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createCartonTopTexture(): THREE.CanvasTexture {
  const w = 512;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  drawPaperGrain(ctx, w, h, '#FFFFFF', 3030);

  // Subtle tuck-flap seam line
  ctx.fillStyle = 'rgba(20,58,46,0.12)';
  ctx.fillRect(24, 34, w - 48, 3);
  ctx.fillStyle = 'rgba(20,58,46,0.07)';
  ctx.fillRect(24, 34, 3, h - 68);
  ctx.fillRect(w - 27, 34, 3, h - 68);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createBrushedFoilTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#CBD3CF';
  ctx.fillRect(0, 0, 256, 256);

  let seed = 4242;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let y = 0; y < 256; y++) {
    const shade = 192 + Math.floor(rand() * 38);
    ctx.fillStyle = `rgb(${shade},${shade + 4},${shade + 2})`;
    ctx.fillRect(0, y, 256, 1);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createContactShadowTexture(peakOpacity: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(128, 128, 8, 128, 128, 122);
  grad.addColorStop(0, `rgba(18, 42, 34, ${peakOpacity})`);
  grad.addColorStop(0.45, `rgba(18, 42, 34, ${peakOpacity * 0.45})`);
  grad.addColorStop(0.8, `rgba(18, 42, 34, ${peakOpacity * 0.1})`);
  grad.addColorStop(1, 'rgba(18, 42, 34, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildRoundedRectShape(w: number, h: number, r: number): THREE.Shape {
  const x = -w / 2;
  const y = -h / 2;
  const shape = new THREE.Shape();
  shape.moveTo(x + r, y);
  shape.lineTo(x + w - r, y);
  shape.quadraticCurveTo(x + w, y, x + w, y + r);
  shape.lineTo(x + w, y + h - r);
  shape.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  shape.lineTo(x + r, y + h);
  shape.quadraticCurveTo(x, y + h, x, y + h - r);
  shape.lineTo(x, y + r);
  shape.quadraticCurveTo(x, y, x + r, y);
  return shape;
}

function createGenericCapsuleGroup(
  scale: number,
  capMat: THREE.Material,
  bodyMat: THREE.Material,
  seamMat: THREE.Material
): THREE.Group {
  const group = new THREE.Group();

  const bodyGeo = new THREE.CapsuleGeometry(0.18 * scale, 0.42 * scale, 16, 28);
  const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
  bodyMesh.rotation.z = Math.PI / 2;
  bodyMesh.position.x = 0.22 * scale;
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;
  group.add(bodyMesh);

  const capRadius = 0.194 * scale;
  const capGeo = new THREE.CapsuleGeometry(capRadius, 0.34 * scale, 16, 28);
  const capMesh = new THREE.Mesh(capGeo, capMat);
  capMesh.rotation.z = Math.PI / 2;
  capMesh.position.x = -0.18 * scale;
  capMesh.castShadow = true;
  capMesh.receiveShadow = true;
  group.add(capMesh);

  const ringGeo = new THREE.TorusGeometry(0.191 * scale, 0.012 * scale, 12, 32);
  const ringMesh = new THREE.Mesh(ringGeo, seamMat);
  ringMesh.rotation.y = Math.PI / 2;
  ringMesh.position.x = 0.085 * scale;
  group.add(ringMesh);

  return group;
}

export default function CapsuleShowcase3D({ className = '' }: CapsuleShowcase3DProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [webglFailed, setWebglFailed] = useState(false);

  const controlsRef = useRef<OrbitControls | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const requestRenderRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const { isSoftwareGl } = probeWebGlOnce();
    const prefersReducedMotion =
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        alpha: false,
        powerPreference: 'high-performance',
      });
    } catch {
      setWebglFailed(true);
      return;
    }

    const width = Math.max(container.clientWidth, 300);
    const height = Math.max(container.clientHeight, 300);

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.02;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height, false);
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.setClearColor('#E3DED1', 1);

    container.innerHTML = '';
    renderer.domElement.style.position = 'absolute';
    renderer.domElement.style.inset = '0';
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.setAttribute('aria-hidden', 'true');
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#E3DED1');
    scene.fog = new THREE.Fog('#E3DED1', 12, 24);

    // Studio reflection map for crisp gelatin & brushed foil highlights
    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envTarget = pmrem.fromScene(roomEnv, 0.04);
    scene.environment = envTarget.texture;
    scene.environmentIntensity = 0.72;
    roomEnv.dispose();
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(31, width / height, 0.1, 40);
    camera.position.copy(DEFAULT_CAMERA_POS);
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.copy(DEFAULT_TARGET);
    controls.enablePan = false;
    controls.enableZoom = false; // Never hijack page scroll wheel
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.08;
    controls.minDistance = 3.8;
    controls.maxDistance = 8.2;
    controls.minPolarAngle = 0.52;
    controls.maxPolarAngle = Math.PI / 2 - 0.08;
    controls.update();
    controlsRef.current = controls;

    // Sculptural 3-point studio lighting: front-left key brightens front face while right side sits in crisp shadow
    const hemiLight = new THREE.HemisphereLight('#F2F7F5', '#B9B09C', 0.52);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight('#FFF9F0', 2.85);
    keyLight.position.set(-3.2, 6.2, 5.4);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 1;
    keyLight.shadow.camera.far = 18;
    const d = 3.2;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight('#BCE2D3', 0.85);
    rimLight.position.set(4.5, 2.8, -2.5);
    scene.add(rimLight);

    const fillLight = new THREE.DirectionalLight('#EFE9DB', 0.3);
    fillLight.position.set(3.2, 1.3, 2.4);
    scene.add(fillLight);

    // Textures & materials
    const frontTex = createCartonFrontTexture();
    const sideTex = createCartonSideTexture();
    const topTex = createCartonTopTexture();
    const foilTex = createBrushedFoilTexture();
    const shadowSoftTex = createContactShadowTexture(0.32);
    const shadowTightTex = createContactShadowTexture(0.42);
    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    frontTex.anisotropy = maxAniso;
    sideTex.anisotropy = maxAniso;
    topTex.anisotropy = maxAniso;
    foilTex.anisotropy = maxAniso;

    const cartonFrontMat = new THREE.MeshStandardMaterial({
      map: frontTex,
      roughness: 0.62,
      metalness: 0.0,
    });
    const cartonSideMat = new THREE.MeshStandardMaterial({
      map: sideTex,
      roughness: 0.72,
      metalness: 0.0,
    });
    const cartonTopMat = new THREE.MeshStandardMaterial({
      map: topTex,
      roughness: 0.68,
      metalness: 0.0,
    });
    const cartonBottomMat = new THREE.MeshStandardMaterial({
      color: '#D9D4C8',
      roughness: 0.85,
      metalness: 0.0,
    });
    const foilMat = new THREE.MeshStandardMaterial({
      color: '#D4DBD7',
      map: foilTex,
      roughness: 0.24,
      metalness: 0.88,
    });
    const blisterDomeMat = new THREE.MeshPhysicalMaterial({
      color: '#FFFFFF',
      roughness: 0.08,
      metalness: 0.0,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
    });
    const capMat = new THREE.MeshPhysicalMaterial({
      color: '#143A2E',
      roughness: 0.16,
      metalness: 0.06,
      clearcoat: 0.96,
      clearcoatRoughness: 0.08,
    });
    const bodyMat = new THREE.MeshPhysicalMaterial({
      color: '#FFFFFF',
      roughness: 0.2,
      metalness: 0.0,
      clearcoat: 0.9,
      clearcoatRoughness: 0.12,
    });
    const seamMat = new THREE.MeshStandardMaterial({
      color: '#091F18',
      roughness: 0.32,
      metalness: 0.15,
    });
    const broadShadowMat = new THREE.MeshBasicMaterial({
      map: shadowSoftTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.85,
    });
    const tightShadowMat = new THREE.MeshBasicMaterial({
      map: shadowTightTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.9,
    });

    const disposables: Array<{ dispose: () => void }> = [
      frontTex,
      sideTex,
      topTex,
      foilTex,
      shadowSoftTex,
      shadowTightTex,
      cartonFrontMat,
      cartonSideMat,
      cartonTopMat,
      cartonBottomMat,
      foilMat,
      blisterDomeMat,
      capMat,
      bodyMat,
      seamMat,
      broadShadowMat,
      tightShadowMat,
    ];
    const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
      disposables.push(g);
      return g;
    };

    const heroRoot = new THREE.Group();
    scene.add(heroRoot);

    // NO pedestal disc — soft grounded contact shadows directly on the warm studio surface
    const floorShadow = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(4.8, 3.6)), broadShadowMat);
    floorShadow.rotation.x = -Math.PI / 2;
    floorShadow.position.set(0.06, 0.002, 0.16);
    heroRoot.add(floorShadow);

    // 1. Believable generic carton angled away to expose crisp three-quarter depth (front + right side)
    const cartonGroup = new THREE.Group();
    cartonGroup.position.set(-0.38, 0, -0.32);
    cartonGroup.rotation.y = -0.2;

    const cartonGeo = trackGeo(new THREE.BoxGeometry(1.52, 1.98, 0.9));
    // BoxGeometry face order: +x, -x, +y, -y, +z (front), -z (back)
    const cartonMaterials = [
      cartonSideMat,
      cartonSideMat,
      cartonTopMat,
      cartonBottomMat,
      cartonFrontMat,
      cartonSideMat,
    ];
    const cartonMesh = new THREE.Mesh(cartonGeo, cartonMaterials);
    cartonMesh.position.y = 1.02;
    cartonMesh.castShadow = true;
    cartonMesh.receiveShadow = true;
    cartonGroup.add(cartonMesh);

    const cartonEdgesGeo = trackGeo(new THREE.EdgesGeometry(cartonGeo));
    const cartonEdgesMat = new THREE.LineBasicMaterial({
      color: '#9C9686',
      transparent: true,
      opacity: 0.34,
    });
    disposables.push(cartonEdgesMat);
    const cartonEdges = new THREE.LineSegments(cartonEdgesGeo, cartonEdgesMat);
    cartonEdges.position.y = 1.02;
    cartonGroup.add(cartonEdges);

    const cartonShadow = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(2.45, 1.48)), tightShadowMat);
    cartonShadow.rotation.x = -Math.PI / 2;
    cartonShadow.position.set(-0.04, 0.005, -0.02);
    cartonGroup.add(cartonShadow);

    heroRoot.add(cartonGroup);

    // 2. Unbranded brushed aluminum blister strip (6 sealed capsules)
    const blisterGroup = new THREE.Group();
    blisterGroup.position.set(-0.14, 0.048, 0.78);
    blisterGroup.rotation.y = -0.22;
    blisterGroup.rotation.x = 0.04;

    const foilShape = buildRoundedRectShape(1.56, 0.92, 0.08);
    const foilGeo = trackGeo(
      new THREE.ExtrudeGeometry(foilShape, {
        depth: 0.024,
        bevelEnabled: true,
        bevelThickness: 0.008,
        bevelSize: 0.008,
        bevelSegments: 2,
      })
    );
    foilGeo.rotateX(-Math.PI / 2);
    const foilBase = new THREE.Mesh(foilGeo, foilMat);
    foilBase.castShadow = true;
    foilBase.receiveShadow = true;
    blisterGroup.add(foilBase);

    const blisterShadow = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(2.0, 1.25)), tightShadowMat);
    blisterShadow.rotation.x = -Math.PI / 2;
    blisterShadow.position.set(-0.04, -0.042, 0.02);
    blisterGroup.add(blisterShadow);

    const miniDomeGeo = trackGeo(new THREE.CapsuleGeometry(0.102, 0.16, 10, 18));
    for (let col = 0; col < 3; col++) {
      for (let row = 0; row < 2; row++) {
        const px = -0.45 + col * 0.45;
        const pz = -0.22 + row * 0.44;
        const innerCap = createGenericCapsuleGroup(0.41, capMat, bodyMat, seamMat);
        innerCap.position.set(px, 0.072, pz);
        blisterGroup.add(innerCap);

        const dome = new THREE.Mesh(miniDomeGeo, blisterDomeMat);
        dome.rotation.z = Math.PI / 2;
        dome.scale.set(1.0, 1.0, 0.85);
        dome.position.set(px, 0.068, pz);
        dome.renderOrder = 2;
        blisterGroup.add(dome);
      }
    }
    heroRoot.add(blisterGroup);

    // 3. Hero sculptural two-piece capsule in foreground right (clear of carton & blister strip)
    const heroCapsule = createGenericCapsuleGroup(1.02, capMat, bodyMat, seamMat);
    heroCapsule.position.set(1.02, 0.2, 0.3);
    heroCapsule.rotation.y = -0.55;
    heroCapsule.rotation.z = 0.03;
    heroRoot.add(heroCapsule);

    const capShadow = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(1.46, 0.54)), tightShadowMat);
    capShadow.rotation.x = -Math.PI / 2;
    capShadow.rotation.z = -0.55;
    capShadow.position.set(1.0, 0.008, 0.3);
    heroRoot.add(capShadow);

    // Render pipeline: gentle idle motion on GPU when reduced-motion is off,
    // strictly on-demand static resting pose on software WebGL or reduced-motion.
    let frameId = 0;
    let disposed = false;
    let renderBusy = false;
    let renderDirty = false;
    let isDragging = false;
    let startTime = performance.now();

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!sync) {
        frameId = window.setTimeout(cb, 80);
        return;
      }
      gl.flush();
      const poll = () => {
        if (disposed) {
          gl.deleteSync(sync);
          return;
        }
        const state = gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function renderFrame() {
      if (disposed) return;
      controls.update();
      renderer.render(scene, camera);
    }

    function requestRender() {
      if (disposed) return;
      if (renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      frameId = requestAnimationFrame(() => {
        if (disposed) return;
        renderDirty = false;
        renderFrame();
        const done = () => {
          renderBusy = false;
          if (renderDirty && !disposed) requestRender();
        };
        if (isSoftwareGl) afterDraw(done);
        else done();
      });
    }

    const enableIdleMotion = !isSoftwareGl && !prefersReducedMotion;
    let idleRaf = 0;
    function tickIdle(now: number) {
      if (disposed || !enableIdleMotion) return;
      if (!isDragging) {
        const elapsed = (now - startTime) / 1000;
        heroRoot.rotation.y = Math.sin(elapsed * 0.42) * 0.085;
        heroCapsule.position.y = 0.21 + Math.sin(elapsed * 0.85) * 0.011;
      }
      renderFrame();
      idleRaf = requestAnimationFrame(tickIdle);
    }

    requestRenderRef.current = () => {
      if (enableIdleMotion) return;
      requestRender();
    };

    const onControlStart = () => {
      isDragging = true;
    };
    const onControlEnd = () => {
      isDragging = false;
      startTime = performance.now();
    };
    const onControlChange = () => {
      if (!enableIdleMotion) requestRender();
    };
    controls.addEventListener('start', onControlStart);
    controls.addEventListener('end', onControlEnd);
    controls.addEventListener('change', onControlChange);

    // Coalesce ResizeObserver callbacks into rAF and skip no-op resizes to avoid
    // "ResizeObserver loop completed with undelivered notifications".
    let lastW = width;
    let lastH = height;
    let resizeRaf = 0;
    const applyResize = () => {
      resizeRaf = 0;
      if (!container || disposed) return;
      const rect = container.getBoundingClientRect();
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      if (w <= 0 || h <= 0 || (w === lastW && h === lastH)) return;
      lastW = w;
      lastH = h;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
      if (!enableIdleMotion) requestRender();
    };
    const resizeObserver = new ResizeObserver(() => {
      if (disposed || resizeRaf) return;
      resizeRaf = requestAnimationFrame(applyResize);
    });
    resizeObserver.observe(container);

    // Initial draw
    if (enableIdleMotion) {
      idleRaf = requestAnimationFrame(tickIdle);
    } else {
      requestRender();
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      cancelAnimationFrame(idleRaf);
      cancelAnimationFrame(resizeRaf);
      window.clearTimeout(frameId);
      resizeObserver.disconnect();
      controls.removeEventListener('start', onControlStart);
      controls.removeEventListener('end', onControlEnd);
      controls.removeEventListener('change', onControlChange);
      controls.dispose();
      envTarget.dispose();
      for (const item of disposables) {
        item.dispose();
      }
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
      requestRenderRef.current = null;
      controlsRef.current = null;
      cameraRef.current = null;
    };
  }, []);

  const handleZoom = (factor: number) => {
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    _tmpVec.subVectors(cam.position, ctrl.target);
    const nextLen = THREE.MathUtils.clamp(_tmpVec.length() * factor, ctrl.minDistance, ctrl.maxDistance);
    _tmpVec.setLength(nextLen);
    cam.position.copy(ctrl.target).add(_tmpVec);
    ctrl.update();
    requestRenderRef.current?.();
  };

  const handleReset = () => {
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    cam.position.copy(DEFAULT_CAMERA_POS);
    ctrl.target.copy(DEFAULT_TARGET);
    ctrl.update();
    requestRenderRef.current?.();
  };

  if (webglFailed) {
    return <CapsuleFallbackIllustration />;
  }

  return (
    <div
      className={`relative h-full min-h-[280px] w-full overflow-hidden bg-[#E3DED1] ${className}`}
      data-testid="capsule-showcase-3d"
    >
      <div
        ref={mountRef}
        className="absolute inset-0 cursor-grab active:cursor-grabbing"
        role="img"
        aria-label="Interactive 3D illustration of a generic sample medicine carton, blister pack, and capsule."
      />

      {/* Compact corner zoom controls (no wide bar, no backdrop-blur over WebGL) */}
      <div className="no-print absolute bottom-3 right-3 flex items-center gap-0.5 rounded-md border border-[#CCC6B8] bg-[#FAF9F6] p-0.5 shadow-xs">
        <button
          type="button"
          onClick={() => handleZoom(1.18)}
          aria-label="Zoom out 3D view"
          className="inline-flex h-7 w-7 items-center justify-center rounded text-[#17211C] transition-colors duration-150 hover:bg-[#E8E4D9]"
        >
          <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => handleZoom(0.84)}
          aria-label="Zoom in 3D view"
          className="inline-flex h-7 w-7 items-center justify-center rounded text-[#17211C] transition-colors duration-150 hover:bg-[#E8E4D9]"
        >
          <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={handleReset}
          aria-label="Reset 3D view"
          className="inline-flex h-7 w-7 items-center justify-center rounded text-[#143A2E] transition-colors duration-150 hover:bg-[#E8E4D9]"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
