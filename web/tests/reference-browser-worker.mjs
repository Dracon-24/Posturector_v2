import createBeltCore from '/belt-core.mjs';

self.onmessage = async ({ data }) => {
  try {
    const lines = [];
    const diagnostics = [];
    const core = await createBeltCore({ print: line => lines.push(line), printErr: line => diagnostics.push(line) });
    const failures = core._belt_verify();
    core._belt_init(0, 0x12345678, 0x12345678);
    for (const [time, kind, ax, ay, az, gx, gy, gz] of data) {
      if (kind > 0) core._belt_command(time, kind);
      else core._belt_step(time, kind, ax / 16384, ay / 16384, az / 16384, gx / 131, gy / 131, gz / 131);
    }
    self.postMessage({ lines, failures, diagnostics });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
