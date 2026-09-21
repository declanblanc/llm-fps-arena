// Ray vs axis-aligned box helpers. Vectors are plain [x, y, z] arrays; dir must be normalized.

export function rayBox(origin, dir, min, max, maxDist = Infinity) {
  let tmin = 0;
  let tmax = maxDist;
  let axis = -1;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(dir[i]) < 1e-9) {
      if (origin[i] < min[i] || origin[i] > max[i]) return null;
      continue;
    }
    const inv = 1 / dir[i];
    let t1 = (min[i] - origin[i]) * inv;
    let t2 = (max[i] - origin[i]) * inv;
    if (t1 > t2) [t1, t2] = [t2, t1];
    if (t1 > tmin) {
      tmin = t1;
      axis = i;
    }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }
  const normal = [0, 0, 0];
  if (axis >= 0) normal[axis] = dir[axis] > 0 ? -1 : 1;
  return { dist: tmin, normal };
}

export function raycastBoxes(origin, dir, boxes, maxDist = Infinity) {
  let best = null;
  for (const box of boxes) {
    const hit = rayBox(origin, dir, box.min, box.max, best ? best.dist : maxDist);
    if (hit && (!best || hit.dist < best.dist)) best = { ...hit, box };
  }
  return best;
}

export function pointAlong(origin, dir, dist) {
  return [origin[0] + dir[0] * dist, origin[1] + dir[1] * dist, origin[2] + dir[2] * dist];
}
