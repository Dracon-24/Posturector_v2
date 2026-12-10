export interface BeltCore {
  _belt_init(timeUs: number, bootA: number, bootB: number): void;
  _belt_step(timeUs: number, input: number, ax: number, ay: number, az: number, gx: number, gy: number, gz: number): void;
  _belt_command(timeUs: number, operation: number): void;
  _belt_snapshot(): void;
  _belt_verify(): number;
}

export default function createBeltCore(options: {
  locateFile?: (path: string) => string;
  wasmBinary?: Uint8Array;
  print: (line: string) => void;
  printErr: (line: string) => void;
}): Promise<BeltCore>;
