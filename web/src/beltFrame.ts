import { MathUtils, Quaternion, Vector3, type Object3D } from 'three';
import design from '../../assets/seated-mannequin/pose-design.json';
import { jointAngles, pivots, type Pose, type Pivot } from './pose';

const pitchAxis = new Vector3(1, 0, 0);
const rollAxis = new Vector3(0, 0, 1);

export type MountChain = ReadonlyArray<{
  joint: Pivot | null;
  rest: [number, number, number, number];
}>;

export function readMountChain(root: Object3D): MountChain {
  const chain: Array<MountChain[number]> = [];
  let node: Object3D | null = root.getObjectByName(design.mount.node) ?? null;
  if (node?.parent?.name !== design.mount.parent) throw new Error('The belt mount must be parented to lumbar');
  for (; node; node = node.parent) {
    chain.unshift({
      joint: pivots.find(pivot => pivot === node?.name) ?? null,
      rest: node.quaternion.toArray(),
    });
    if (node === root) return chain;
  }
  throw new Error('Belt mount is outside the model');
}

export function createJointRotation() {
  const pitch = new Quaternion();
  const roll = new Quaternion();
  return (output: Quaternion, rest: Quaternion, pivot: Pivot, pose: Pose) => {
    const angle = jointAngles(pivot, pose[pivot]);
    pitch.setFromAxisAngle(pitchAxis, MathUtils.degToRad(angle.pitch));
    roll.setFromAxisAngle(rollAxis, MathUtils.degToRad(angle.roll));
    return output.copy(rest).multiply(roll).multiply(pitch);
  };
}

export function createMountOrientation(chain: MountChain) {
  const nodes = chain.map(node => ({ joint: node.joint, rest: new Quaternion().fromArray(node.rest) }));
  const rotate = createJointRotation();
  const local = new Quaternion();
  return (pose: Pose, output: Quaternion) => {
    output.identity();
    for (const node of nodes) {
      output.multiply(node.joint ? rotate(local, node.rest, node.joint, pose) : node.rest);
    }
    return output.normalize();
  };
}
