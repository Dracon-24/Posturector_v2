import {
  ACESFilmicToneMapping, AmbientLight, DirectionalLight, HemisphereLight, Mesh, MeshStandardMaterial,
  OrthographicCamera, PCFShadowMap, Scene, Vector3, WebGLRenderer, type Material, type Object3D, type Texture,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import modelUrl from '../../assets/seated-mannequin/seated-mannequin.glb?url';
import { createMannequin } from './mannequin';
import { pivots, type Pivot, type Pose, type View } from './pose';
import { readMountChain, type MountChain } from './beltFrame';
import { poseAt, poseClockUs, restMotion, type PoseMotion } from './poseMotion';

export type SceneStatus = 'loading' | 'ready' | 'paused' | 'failed' | 'unavailable';

const viewAngles: Record<View, number> = { front: 0, side: -Math.PI / 2, 'three-quarter': -Math.PI * 2 / 9 };

function disposeModel(root: Object3D) {
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  root.traverse(object => {
    if (object instanceof Mesh) {
      object.geometry.dispose();
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) materials.add(material);
    }
  });
  for (const material of materials) {
    if (material instanceof MeshStandardMaterial) {
      if (material.map) textures.add(material.map);
      if (material.normalMap) textures.add(material.normalMap);
    }
    material.dispose();
  }
  for (const texture of textures) texture.dispose();
}

export function mountStudioScene(
  canvas: HTMLCanvasElement,
  viewport: HTMLElement,
  markers: Partial<Record<Pivot, HTMLButtonElement>>,
  status: (state: SceneStatus) => void,
  mountReady: (chain: MountChain) => void,
) {
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.17;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  const scene = new Scene();
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  scene.add(new AmbientLight(0xc5cbd1, 0.35), new HemisphereLight(0xf6f3ee, 0x6c6864, 1.45));
  const key = new DirectionalLight(0xffead8, 2.45);
  key.position.set(-2.4, 3.9, 3.1);
  key.target.position.set(0, 0.76, 0);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, { left: -0.85, right: 0.85, top: 0.85, bottom: -0.85, near: 2, far: 7 });
  key.shadow.normalBias = 0.009;
  key.shadow.bias = -0.0003;
  key.shadow.radius = 5;
  key.shadow.intensity = 0.58;
  const rim = new DirectionalLight(0xb5dbf7, 1.22);
  rim.position.set(1.8, 2.1, -2.6);
  scene.add(key, key.target, rim);

  let motion = restMotion;
  let view: View = 'three-quarter';
  let model: Object3D | undefined;
  const spineMeshes: Mesh[] = [];
  let figure: ReturnType<typeof createMannequin> | undefined;
  let appliedPose: Pose | undefined;
  let frame = 0;
  let disposed = false;
  let lost = false;
  let width = 0;
  let height = 0;
  let ratio = 0;
  const center = new Vector3();
  const point = new Vector3();

  function draw() {
    frame = 0;
    if (!figure || disposed || lost) return;
    const nextWidth = viewport.clientWidth;
    const nextHeight = viewport.clientHeight;
    if (!nextWidth || !nextHeight) return;
    const nextRatio = Math.min(window.devicePixelRatio || 1, 1.65);
    if (nextWidth !== width || nextHeight !== height || nextRatio !== ratio) {
      width = nextWidth;
      height = nextHeight;
      ratio = nextRatio;
      renderer.setPixelRatio(ratio);
      renderer.setSize(width, height, false);
    }
    const aspect = width / height;
    const span = Math.max(0.97, 0.71 / aspect);
    camera.left = -span * aspect / 2;
    camera.right = span * aspect / 2;
    camera.top = span / 2;
    camera.bottom = -span / 2;
    const yaw = viewAngles[view];
    center.set(0, 0.88, 0.075);
    if (view === 'three-quarter') {
      center.x += Math.cos(yaw) * 0.035;
      center.z -= Math.sin(yaw) * 0.035;
    }
    camera.position.set(center.x + Math.sin(yaw) * 3, center.y + 0.06, center.z + Math.cos(yaw) * 3);
    camera.lookAt(center);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    const nowUs = poseClockUs();
    const pose = poseAt(motion, nowUs);
    if (appliedPose !== pose) {
      figure.apply(pose);
      appliedPose = pose;
    }
    for (const guide of spineMeshes) guide.visible = view !== 'front';
    renderer.render(scene, camera);
    for (const pivot of pivots) {
      const marker = markers[pivot];
      if (!marker) continue;
      figure.joints[pivot].getWorldPosition(point).project(camera);
      const x = (point.x / 2 + 0.5) * width;
      const y = (-point.y / 2 + 0.5) * height;
      marker.style.left = `${x}px`;
      marker.style.top = `${y}px`;
    }
    if (viewport.dataset.renderedView !== view) viewport.dataset.renderedView = view;
    if (nowUs < motion.startUs + motion.durationUs) schedule();
  }

  function schedule() {
    if (!frame && !disposed && !lost) frame = requestAnimationFrame(draw);
  }

  function onLost(event: Event) {
    event.preventDefault();
    lost = true;
    status('paused');
  }

  function onRestored() {
    lost = false;
    width = 0;
    status(figure ? 'ready' : 'loading');
    schedule();
  }

  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);
  const observer = new ResizeObserver(schedule);
  observer.observe(viewport);
  new GLTFLoader().loadAsync(modelUrl).then(result => {
    if (disposed) {
      disposeModel(result.scene);
      return;
    }
    model = result.scene;
    const chain = readMountChain(model);
    figure = createMannequin(model);
    model.traverse(object => {
      if (!(object instanceof Mesh)) return;
      if (!(object.material instanceof MeshStandardMaterial) || object.material.name !== 'Spine guide mint') {
        object.castShadow = true;
        object.receiveShadow = true;
        return;
      }
      // Reveal the internal backbone in angled views without tracing the front silhouette.
      object.material.emissive.setHex(0x8ac1b7);
      object.material.emissiveIntensity = 0.62;
      object.material.depthTest = false;
      object.material.depthWrite = false;
      object.material.transparent = true;
      object.material.opacity = 0.76;
      object.renderOrder = 1;
      spineMeshes.push(object);
    });
    scene.add(model);
    mountReady(chain);
    if (!lost) {
      draw();
      status('ready');
    }
  }).catch(error => {
    if (!disposed) {
      console.error('Could not prepare the posture model', error);
      status('failed');
    }
  });

  return {
    update(nextMotion: PoseMotion, nextView: View) {
      motion = nextMotion;
      view = nextView;
      schedule();
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      if (model) disposeModel(model);
      key.shadow.dispose();
      renderer.dispose();
    },
  };
}
