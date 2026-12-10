import { Bone, MathUtils, Object3D, Quaternion, Vector3 } from 'three';
import { pivots, type Pose } from './pose';
import { createJointRotation } from './beltFrame';

function findObject(root: Object3D, name: string): Object3D {
  const object = root.getObjectByName(name);
  if (!object) throw new Error(`Missing model node ${name}`);
  return object;
}

function findBone(root: Object3D, name: string): Bone {
  const object = findObject(root, name);
  if (!(object instanceof Bone)) throw new Error(`Expected a bone at ${name}`);
  return object;
}

class Arm {
  private upper: Bone;
  private forearm: Bone;
  private hand: Bone;
  private wrist: Object3D;
  private pole: Object3D;
  private upperLength: number;
  private forearmLength: number;
  private straight = new Vector3();
  private bend = new Vector3();
  private shoulder = new Vector3();
  private elbow = new Vector3();
  private end = new Vector3();
  private origin = new Vector3();
  private current = new Vector3();
  private desired = new Vector3();
  private world = new Quaternion();
  private inverseParent = new Quaternion();
  private delta = new Quaternion();
  private neutralUpper: Quaternion;
  private neutralForearm: Quaternion;
  private neutralHand = new Quaternion();

  constructor(root: Object3D, side: 'L' | 'R') {
    this.upper = findBone(root, `upper_arm${side}`);
    this.forearm = findBone(root, `forearm${side}`);
    this.hand = findBone(root, `hand${side}`);
    this.wrist = findObject(root, `wrist_target_${side}`);
    this.pole = findObject(root, `elbow_pole_${side}`);
    this.upperLength = this.forearm.position.length();
    this.forearmLength = this.hand.position.length();
    this.neutralUpper = this.upper.quaternion.clone();
    this.neutralForearm = this.forearm.quaternion.clone();
    this.hand.getWorldQuaternion(this.neutralHand);
  }

  private aim(bone: Bone, child: Bone, point: Vector3) {
    bone.getWorldPosition(this.origin);
    child.getWorldPosition(this.current).sub(this.origin).normalize();
    this.desired.copy(point).sub(this.origin).normalize();
    bone.getWorldQuaternion(this.world);
    bone.parent!.getWorldQuaternion(this.inverseParent).invert();
    this.delta.setFromUnitVectors(this.current, this.desired);
    bone.quaternion.copy(this.inverseParent).multiply(this.delta).multiply(this.world);
    bone.updateWorldMatrix(false, true);
  }

  place() {
    this.upper.quaternion.copy(this.neutralUpper);
    this.forearm.quaternion.copy(this.neutralForearm);
    this.upper.updateWorldMatrix(true, true);
    this.upper.getWorldPosition(this.shoulder);
    this.wrist.getWorldPosition(this.end);
    const a = this.upperLength;
    const b = this.forearmLength;
    const distance = MathUtils.clamp(this.straight.subVectors(this.end, this.shoulder).length(),
      Math.abs(a - b) + 0.0001, a + b - 0.0001);
    this.straight.normalize();
    this.pole.getWorldPosition(this.bend).sub(this.shoulder);
    this.bend.addScaledVector(this.straight, -this.bend.dot(this.straight)).normalize();
    // Two fixed-length arm segments meet at the elbow nearest the design pole.
    const along = (a * a - b * b + distance * distance) / (2 * distance);
    const height = Math.sqrt(Math.max(0, a * a - along * along));
    this.elbow.copy(this.shoulder).addScaledVector(this.straight, along).addScaledVector(this.bend, height);
    this.aim(this.upper, this.forearm, this.elbow);
    this.aim(this.forearm, this.hand, this.end);
    this.forearm.getWorldQuaternion(this.inverseParent).invert();
    this.hand.quaternion.copy(this.inverseParent).multiply(this.neutralHand);
  }
}

export function createMannequin(root: Object3D) {
  const joints = {
    pelvis: findBone(root, 'pelvis'),
    lumbar: findBone(root, 'lumbar'),
    chest: findBone(root, 'chest'),
  };
  const rest = {
    pelvis: joints.pelvis.quaternion.clone(),
    lumbar: joints.lumbar.quaternion.clone(),
    chest: joints.chest.quaternion.clone(),
  };
  const wrists = [new Arm(root, 'L'), new Arm(root, 'R')];
  const rotate = createJointRotation();

  return {
    joints,
    apply(pose: Pose) {
      for (const pivot of pivots) {
        rotate(joints[pivot].quaternion, rest[pivot], pivot, pose);
      }
      root.updateMatrixWorld(true);
      for (const arm of wrists) arm.place();
      root.updateMatrixWorld(true);
    },
  };
}
