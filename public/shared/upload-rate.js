// Retain a short byte history per transfer, including idle intervals.
export function uploadRate(now = () => performance.now()) {
  const samples = [{ time: now(), bytes: 0 }];
  let total = 0;
  return (bytes = total) => {
    const time = now();
    total = bytes;
    while (samples.length > 1 && samples[1].time <= time - 2000) samples.shift();
    const first = samples[0];
    if (time - samples.at(-1).time >= 250) samples.push({ time, bytes });
    const elapsed = time - first.time;
    return elapsed >= 250 ? Math.round(((bytes - first.bytes) * 1000) / elapsed) : null;
  };
}
