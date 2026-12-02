const vertexSource = `
  attribute vec3 aPosition;
  attribute vec3 aColor;
  attribute vec2 aUv;
  uniform vec3 uOrigin;
  uniform vec2 uYaw;
  uniform vec2 uRoll;
  uniform vec2 uLean;
  uniform vec3 uCamera;
  uniform vec3 uRight;
  uniform vec3 uUp;
  uniform vec3 uForward;
  uniform vec2 uFocal;
  varying mediump vec3 vColor;
  varying mediump vec2 vUv;
  varying mediump float vDepth;

  void main() {
    vec3 rolled = vec3(
      aPosition.x,
      aPosition.y * uRoll.x - aPosition.z * uRoll.y,
      aPosition.y * uRoll.y + aPosition.z * uRoll.x
    );
    vec3 local = vec3(
      rolled.x * uLean.x - rolled.y * uLean.y,
      rolled.x * uLean.y + rolled.y * uLean.x,
      rolled.z
    );
    vec3 world = uOrigin + vec3(
      local.x * uYaw.x - local.z * uYaw.y,
      local.y,
      local.x * uYaw.y + local.z * uYaw.x
    );
    vec3 relative = world - uCamera;
    float depth = dot(relative, uForward);
    gl_Position = vec4(
      dot(relative, uRight) * uFocal.x,
      dot(relative, uUp) * uFocal.y,
      1.003 * depth - 0.361,
      depth
    );
    vColor = aColor;
    vUv = aUv;
    vDepth = depth;
  }
`;

const fragmentSource = `
  precision mediump float;
  uniform sampler2D uRoad;
  uniform bool uTextured;
  uniform vec3 uHaze;
  varying mediump vec3 vColor;
  varying mediump vec2 vUv;
  varying mediump float vDepth;

  void main() {
    vec3 source = uTextured ? texture2D(uRoad, vUv).rgb : vColor;
    float haze = smoothstep(34.0, 115.0, vDepth) * 0.67;
    gl_FragColor = vec4(mix(source, uHaze, haze), 1.0);
  }
`;

function programFor(gl) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw Error(gl.getShaderInfoLog(shader));
    }
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw Error(gl.getProgramInfoLog(program));
  }
  return program;
}

const WHITE = "#ffffff";
const KERB_HEIGHT = .17;

function rgb(color) {
  const value = parseInt(color.slice(1), 16);
  return [(value >> 16) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
}

function quad(mesh, a, b, c, d, color, textured = false) {
  const shade = rgb(color);
  const corners = [a, b, c, d];
  const uvs = textured ? [[0, 0], [1, 0], [1, 1], [0, 1]] : [[0, 0], [0, 0], [0, 0], [0, 0]];
  for (const index of [0, 1, 2, 0, 2, 3]) {
    mesh.push(...corners[index], ...shade, ...uvs[index]);
  }
}

function slab(mesh, x, z, w, d, y, color, textured) {
  quad(mesh, [x, y, z], [x + w, y, z], [x + w, y, z + d], [x, y, z + d], color, textured);
}

function block(mesh, x, y, z, w, h, d, colors) {
  const right = x + w;
  const top = y + h;
  const back = z + d;
  const [roof, front = roof, side = front, rear = front] = colors;
  slab(mesh, x, z, w, d, top, roof);
  quad(mesh, [x, y, z], [right, y, z], [right, top, z], [x, top, z], front);
  quad(mesh, [right, y, z], [right, y, back], [right, top, back], [right, top, z], side);
  quad(mesh, [right, y, back], [x, y, back], [x, top, back], [right, top, back], rear);
  quad(mesh, [x, y, back], [x, y, z], [x, top, z], [x, top, back], side);
}

function building(mesh, [x, z, w, d, tone, relief], colors) {
  const [roof, rim, wall, shaded] = colors[tone];
  const height = 2.65 + relief * 1.65;
  slab(mesh, x + .7, z + .6, w + .85, d + .85, .025, "#354e48");
  block(mesh, x, 0, z, w, height, d, [roof, shaded, wall, shaded]);
  block(mesh, x - .09, height - .14, z - .09, w + .18, .18, d + .18, [roof, rim, shaded]);
  block(mesh, x + w * .56, height + .035, z + d * .32, w * .24, .42, d * .35, [rim, roof, wall]);

  for (let y = .93; y + .8 < height; y += 1.44) {
    for (let at = .65; at + .75 < w; at += 1.58) {
      const window = (Math.round(at + y + x) % 5 === 0) ? "#e7ba83" : "#344f58";
      block(mesh, x + at, y, z - .032, .73, .78, .04, [rim, window, wall, window]);
      block(mesh, x + at, y, z + d - .008, .73, .78, .04, [rim, window, wall, window]);
    }
    for (let at = .62; at + .7 < d; at += 1.55) {
      block(mesh, x - .035, y, z + at, .044, .78, .71, [rim, wall, "#314850"]);
      block(mesh, x + w - .009, y, z + at, .044, .78, .71, [rim, wall, "#405863"]);
    }
  }

  block(mesh, x + w * .45, .04, z + d, Math.min(1.2, w / 4), 1.78, .065,
    [rim, wall, "#35464a", "#35464a"]);
}

function obstacle(mesh, { x, y: z, w, h: d, kind }) {
  const left = x - w / 2;
  const front = z - d / 2;
  slab(mesh, left + .18, front + .2, w + .25, d + .18, .035, "#243637");
  if (kind === "barrier") {
    for (const offset of [.28, w - .52]) {
      block(mesh, left + offset, 0, front, .23, .67, d, ["#55535a", "#33373c"]);
    }
    block(mesh, left, .64, z - .14, w, .57, .28, ["#ffd18f", "#ed8953", "#b6674c"]);
    for (let offset = .22; offset + .28 < w; offset += .64) {
      for (const face of [z - .147, z + .147]) {
        quad(mesh, [left + offset, .70, face], [left + offset + .23, .70, face],
          [left + offset + .40, 1.16, face], [left + offset + .17, 1.16, face], "#fff0b6");
      }
    }
  } else if (kind === "van") {
    block(mesh, left, .16, front, w, .94, d, ["#ddc6a3", "#a49080", "#c2a483"]);
    const sideways = w > d;
    const cabX = left + (sideways ? .24 : .18);
    const cabZ = front + (sideways ? .18 : .24);
    block(mesh, cabX, .66, cabZ, sideways ? .86 : w - .36, .48, sideways ? d - .36 : .86,
      ["#b8a99b", "#3a515b", "#627577", "#49606a"]);
  } else if (kind === "crate") {
    block(mesh, left, 0, front, w, .65, d, ["#c6996f", "#876750", "#987154"]);
    for (const offset of [.24, w - .38]) {
      block(mesh, left + offset, 0, front - .015, .13, .66, d + .03, ["#c8a482", "#b18e6c"]);
    }
  } else {
    block(mesh, left, 0, front, w, .11, d, ["#5d4e4d", "#473c3b"]);
    block(mesh, x - .24, .10, z - .24, .48, .36, .48, ["#f7925d", "#c66a4a"]);
    block(mesh, x - .17, .45, z - .17, .34, .16, .34, ["#ffdda0", "#eac68e"]);
    block(mesh, x - .10, .60, z - .10, .20, .21, .20, ["#eea166", "#d2784e"]);
  }
}

function tree(mesh, x, z) {
  slab(mesh, x - .4, z - .54, 2.08, 2.1, .025, "#364c43");
  block(mesh, x - .14, 0, z - .14, .28, 1.60, .28, ["#7b7760", "#605342"]);
  block(mesh, x - .79, .84, z - .72, 1.60, 1.12, 1.48, ["#60937a", "#4c745f", "#365d51"]);
  block(mesh, x - .52, 1.94, z - .48, 1.09, .66, 1.05, ["#80ad87", "#5f8f75", "#4b7664"]);
}

function gate(mesh, x, z, heading) {
  const crosswise = heading === "east-west";
  const span = 12.5;
  const lintel = ["#bc657d", "#74394c"];
  for (const side of [-1, 1]) {
    const left = x + (crosswise ? 0 : side * 6.05) - .24;
    const top = z + (crosswise ? side * 6.05 : 0) - .24;
    block(mesh, left, 0, top, .48, 3.4, .48, ["#e1ccaa", "#a59170"]);
  }
  const w = crosswise ? .62 : span;
  const d = crosswise ? span : .62;
  block(mesh, x - w / 2, 3.33, z - d / 2, w, .90, d, lintel);
  block(mesh, x - w / 2 - .13, 4.23, z - d / 2 - .13, w + .26, .15, d + .26, ["#ebcea4", "#bc9974"]);
}

// A painted board: `text` on a framed panel `height` pixels tall, shown on every quad in `faces`.
// Each face lists its corners from the reader's top left, clockwise.
function signBoard(gl, text, [frame, panel, ink], faces, height = 28) {
  const canvas = document.createElement("canvas");
  canvas.width = 224;
  canvas.height = height;
  const context = canvas.getContext("2d");
  context.fillStyle = frame;
  context.fillRect(0, 0, 224, height);
  context.fillStyle = panel;
  context.fillRect(2, 2, 220, height - 4);
  context.fillStyle = ink;
  context.font = `bold ${Math.round(height * .68)}px system-ui`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(text, 112, height / 2);
  const texture = pixelTexture(gl);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
  const data = [];
  for (const corners of faces) quad(data, ...corners, WHITE, true);
  return { ...upload(gl, data), texture };
}

function entrySign(gl, { x, y: z }) {
  return signBoard(gl, "จุฬาลงกรณ์มหาวิทยาลัย", ["#f3ddab", "#74394c", "#ffeed0"], [-1, 1].map((side) => {
    const face = z + side * .313;
    const left = x - side * 4.3;
    const right = x + side * 4.3;
    return [[left, 4.13, face], [right, 4.13, face], [right, 3.42, face], [left, 3.42, face]];
  }));
}

const SHOP_ROOF = { back: 3.35, front: 2.6, reach: 2.3 };

// The shop's name, on the edge of the awning facing the road and on the wall facing the car at the start.
function shopSign(gl, { x, y: z, w, h: d }) {
  const edge = x + w + SHOP_ROOF.reach + .03;
  const south = z + d + .03;
  return signBoard(gl, "ข้าวแกงลุงโต้ง", ["#ffc94a", "#c8324f", "#fff3d6"], [
    [[edge, 4.15, z + d - .4], [edge, 4.15, z + .4], [edge, 2.55, z + .4], [edge, 2.55, z + d - .4]],
    [[x - .3, 4.0, south], [x + w + 1.6, 4.0, south], [x + w + 1.6, 2.6, south], [x - .3, 2.6, south]],
  ], 40);
}

const curries = [
  ["#9cc04f", "#86aa42", "#6f9038", "#86aa42"], ["#e2552b", "#c8441f", "#a8381a", "#c8441f"],
  ["#ffc94a", "#e0a82e", "#bf8c22", "#e0a82e"], ["#a86a3a", "#8f5830", "#754828", "#8f5830"],
];
const DUSK_SHADOW = "#152826";
// Light is added on top of what is already drawn, so these colours are how much brighter a spot gets.
const WARM_GLOW = "#3d2f10";
const SOFT_GLOW = "#241c0a";

// A wooden house on stilts with a gabled roof. Some windows are lit; their glow goes into `glow`.
function stiltHouse(mesh, glow, [x, z, w, d, tone, relief], colors, index) {
  const [roof, rim, wall, shaded] = colors[tone];
  const floor = 1.2;
  const height = 2.05 + relief * .45;
  const top = floor + height;
  const post = ["#3f3029", "#2e231e", "#352822"];
  slab(mesh, x + .7, z + .6, w + .85, d + .85, .025, DUSK_SHADOW);
  for (const px of w > 8 ? [x + .25, x + w / 2 - .15, x + w - .55] : [x + .25, x + w - .55]) {
    for (const pz of [z + .25, z + d - .55]) block(mesh, px, 0, pz, .3, floor, .3, post);
  }
  block(mesh, x - .22, floor - .14, z - .22, w + .44, .14, d + .44, [rim, shaded, shaded]);
  block(mesh, x, floor, z, w, height, d, [shaded, wall, shaded, wall]);

  // The ridge runs along the longer side, and the roof overhangs the walls.
  const over = .55;
  const rise = Math.min(w, d) * .3;
  const shade = shaded;
  if (w >= d) {
    const mid = z + d / 2;
    quad(mesh, [x - over, top - .1, z - over], [x + w + over, top - .1, z - over], [x + w + over, top + rise, mid], [x - over, top + rise, mid], roof);
    quad(mesh, [x - over, top + rise, mid], [x + w + over, top + rise, mid], [x + w + over, top - .1, z + d + over], [x - over, top - .1, z + d + over], roof);
    for (const gx of [x, x + w]) quad(mesh, [gx, top, z], [gx, top, z + d], [gx, top + rise * .9, mid], [gx, top + rise * .9, mid], shade);
  } else {
    const mid = x + w / 2;
    quad(mesh, [x - over, top - .1, z - over], [x - over, top - .1, z + d + over], [mid, top + rise, z + d + over], [mid, top + rise, z - over], roof);
    quad(mesh, [mid, top + rise, z - over], [mid, top + rise, z + d + over], [x + w + over, top - .1, z + d + over], [x + w + over, top - .1, z - over], roof);
    for (const gz of [z, z + d]) quad(mesh, [x, top, gz], [x + w, top, gz], [mid, top + rise * .9, gz], [mid, top + rise * .9, gz], wall);
  }

  const sill = floor + .62;
  let count = 0;
  for (let at = .8; at + .9 < w; at += 2.1) {
    for (const [face, out] of [[z, -1], [z + d, 1]]) {
      const lit = (index * 7 + count++ * 3) % 5 < 2;
      const pane = lit ? "#ffc94a" : "#2b2533";
      block(mesh, x + at, sill, face + (out < 0 ? -.04 : 0), .85, .85, .04, [rim, pane, wall, pane]);
      if (lit) {
        const zf = face + out * .07;
        quad(glow, [x + at - .45, sill - .45, zf], [x + at + 1.3, sill - .45, zf], [x + at + 1.3, sill + 1.3, zf], [x + at - .45, sill + 1.3, zf], WARM_GLOW);
        slab(glow, x + at - .6, out < 0 ? face - 3 : face + .2, 2.05, 2.8, .06, SOFT_GLOW);
      }
    }
  }
  for (let at = .8; at + .9 < d; at += 2.3) {
    for (const [face, out] of [[x, -1], [x + w, 1]]) {
      const lit = (index * 5 + count++ * 3) % 6 < 2;
      const pane = lit ? "#ffc94a" : "#2b2533";
      block(mesh, face + (out < 0 ? -.04 : 0), sill, z + at, .04, .85, .8, [rim, wall, pane]);
      if (lit) {
        const xf = face + out * .07;
        quad(glow, [xf, sill - .45, z + at - .45], [xf, sill - .45, z + at + 1.25], [xf, sill + 1.3, z + at + 1.25], [xf, sill + 1.3, z + at - .45], WARM_GLOW);
      }
    }
  }
  // Steps down from the door on the south side.
  const doorX = x + w * .42;
  block(mesh, doorX, floor, z + d, 1.0, 1.7, .05, [rim, "#3a2c26", "#3a2c26", "#33261f"]);
  for (let step = 0; step < 3; step++) {
    block(mesh, doorX - .1, 0, z + d + .05 + step * .42, 1.2, floor - .1 - step * .38, .42, ["#5a4334", "#463428", "#4e3a2d"]);
  }
}

// A coconut palm. `seed` gives each one its own lean and turn.
function palm(mesh, x, z, seed) {
  slab(mesh, x - 1, z - .8, 2.6, 2.3, .025, DUSK_SHADOW);
  const lean = ((seed * 37) % 7 - 3) * .05;
  let px = x;
  for (let part = 0; part < 4; part++) {
    block(mesh, px - .13, part * 1.05, z - .13, .26, 1.08, .26, ["#5a4636", "#46362a", "#3b2d24"]);
    px += lean;
  }
  const top = 4.2;
  for (let leaf = 0; leaf < 6; leaf++) {
    const angle = leaf * Math.PI / 3 + seed;
    const dx = Math.cos(angle);
    const dz = Math.sin(angle);
    const sx = -dz * .34;
    const sz = dx * .34;
    const mid = [px + dx * 1.25, top + .3, z + dz * 1.25];
    const tip = [px + dx * 2.4, top - .95, z + dz * 2.4];
    quad(mesh, [px - sx, top, z - sz], [px + sx, top, z + sz], [mid[0] + sx, mid[1], mid[2] + sz], [mid[0] - sx, mid[1], mid[2] - sz],
      leaf % 2 ? "#2f6a4a" : "#3d8055");
    quad(mesh, [mid[0] - sx, mid[1], mid[2] - sz], [mid[0] + sx, mid[1], mid[2] + sz],
      [tip[0] + sx * .35, tip[1], tip[2] + sz * .35], [tip[0] - sx * .35, tip[1], tip[2] - sz * .35], leaf % 2 ? "#25573d" : "#2f6a4a");
  }
  block(mesh, px - .2, top - .28, z - .2, .4, .3, .4, ["#4a3a2a", "#3a2d21"]);
}

// A leafy tree with a wide crown, for the banyan on the roundabout and the gardens.
function shadeTree(mesh, x, z, size = 1) {
  slab(mesh, x - 1.1 * size, z - .9 * size, 2.8 * size, 2.6 * size, .025, DUSK_SHADOW);
  block(mesh, x - .2 * size, 0, z - .2 * size, .4 * size, 1.9 * size, .4 * size, ["#5a4636", "#46362a", "#3b2d24"]);
  block(mesh, x - 1.3 * size, 1.5 * size, z - 1.2 * size, 2.6 * size, 1.3 * size, 2.4 * size, ["#356e4c", "#2a5a40", "#1f4a3c"]);
  block(mesh, x - .85 * size, 2.75 * size, z - .8 * size, 1.7 * size, .8 * size, 1.6 * size, ["#44825a", "#356e4c", "#2a5a40"]);
}

// The curry shop: open toward the road, a counter of trays under a striped lean-to roof, bulbs along the front.
function shop(mesh, glow, { x, y: z, w, h: d }) {
  const wall = ["#8a6a50", "#6b4f3c", "#5a4334", "#6b4f3c"];
  const post = ["#d9dde3", "#8d949e", "#aab0b9"];
  const front = x + w;
  const edge = front + SHOP_ROOF.reach;
  slab(mesh, x - .3, z - .3, w + SHOP_ROOF.reach + .5, d + .6, .03, "#41363c");
  block(mesh, x, 0, z, .22, 3.0, d, wall);
  block(mesh, x, 0, z, w * .78, 2.75, .2, wall);
  block(mesh, x, 0, z + d - .2, w * .78, 2.75, .2, wall);
  for (const pz of [z + .1, z + d - .3]) block(mesh, edge - .25, 0, pz, .2, 4.15, .2, post);
  block(mesh, x + w + 1.4, 0, z + d - .2, .2, 4.0, .2, post);
  // Stainless counter with a row of curry trays, and a rice pot at the end.
  const counter = front - 1.3;
  block(mesh, counter, 0, z + .9, 1.1, .95, d - 1.8, ["#d8dde2", "#8d949e", "#aab0b9"]);
  const tray = (d - 3.2) / 6;
  for (let pot = 0; pot < 6; pot++) {
    block(mesh, counter + .12, .95, z + 1.05 + pot * tray, .86, .09, tray - .14, curries[pot % 4]);
  }
  block(mesh, counter + .2, .95, z + d - 1.9, .7, .5, .7, ["#e9edf0", "#aab0b9", "#c3c9d0"]);
  // Lean-to roof in red and cream stripes, sloping down toward the road.
  const stripes = 8;
  for (let stripe = 0; stripe < stripes; stripe++) {
    const from = z - .4 + stripe * (d + .8) / stripes;
    const to = from + (d + .8) / stripes;
    quad(mesh, [x - .3, SHOP_ROOF.back, from], [x - .3, SHOP_ROOF.back, to], [edge, SHOP_ROOF.front, to], [edge, SHOP_ROOF.front, from],
      stripe % 2 ? "#f4f1e8" : "#c8324f");
  }
  // Bare bulbs along the front edge, and the light they throw on the ground.
  for (let bulb = 0; bulb < 4; bulb++) {
    const bz = z + 1.2 + bulb * (d - 2.4) / 3;
    block(mesh, edge - .5, SHOP_ROOF.front - .42, bz - .09, .18, .18, .18, ["#fff3c4", "#ffe08a", "#ffd76e", "#ffe08a"]);
    for (const [ax, az] of [[.55, 0], [0, .55]]) {
      quad(glow, [edge - .41 - ax, SHOP_ROOF.front - .9, bz - az], [edge - .41 + ax, SHOP_ROOF.front - .9, bz + az],
        [edge - .41 + ax, SHOP_ROOF.front + .2, bz + az], [edge - .41 - ax, SHOP_ROOF.front + .2, bz - az], WARM_GLOW);
    }
  }
  slab(glow, front - 1.6, z - .5, SHOP_ROOF.reach + 5.5, d + 1, .06, WARM_GLOW);
  slab(glow, front - .6, z + 1, SHOP_ROOF.reach + 2.2, d - 2, .065, SOFT_GLOW);
}

// Two gate posts with lanterns on the verge in front of a customer's house.
function houseGate(mesh, glow, { x, y: z, house }, isRoad) {
  const [dx, dz] = { N: [0, -1], S: [0, 1], W: [-1, 0], E: [1, 0] }[house];
  let reach = 0;
  while (reach < 30 && isRoad(x + dx * reach, z + dz * reach)) reach += .25;
  const gx = x + dx * (reach + 1.1);
  const gz = z + dz * (reach + 1.1);
  for (const side of [-1, 1]) {
    const px = gx - dz * side * 1.5;
    const pz = gz + dx * side * 1.5;
    block(mesh, px - .13, 0, pz - .13, .26, 1.55, .26, ["#7a5a44", "#4a372b", "#5a4334"]);
    block(mesh, px - .18, 1.55, pz - .18, .36, .3, .36, ["#fff3c4", "#ffc94a", "#ffd76e", "#ffc94a"]);
    block(mesh, px - .22, 1.85, pz - .22, .44, .07, .44, ["#4a372b"]);
    for (const [ax, az] of [[.6, 0], [0, .6]]) {
      quad(glow, [px - ax, 1.1, pz - az], [px + ax, 1.1, pz + az], [px + ax, 2.3, pz + az], [px - ax, 2.3, pz - az], WARM_GLOW);
    }
  }
  slab(glow, gx - 2.2, gz - 2.2, 4.4, 4.4, .06, SOFT_GLOW);
}

// Returns the solid scenery and, separately, the patches of light that are added on top of it.
function cityMesh(scene) {
  const mesh = [];
  const glow = [];
  const kerb = scene.dusk ? ["#75656a", "#4d4147", "#5d4f55"] : ["#c9c0a2", "#8d8870", "#a39c82"];
  if (scene.campus) slab(mesh, -130, -130, scene.width + 260, scene.height + 260, -.04, "#777e56");
  else slab(mesh, -130, -130, 368, 330, -.04, "#1f3a36");
  scene.buildings.forEach((item, index) => {
    if (scene.dusk) stiltHouse(mesh, glow, item, scene.roofColors, index);
    else building(mesh, item, scene.roofColors);
  });
  for (const item of scene.obstacles) obstacle(mesh, item);
  scene.treeSpots.forEach(([x, z], index) => {
    if (!scene.dusk) tree(mesh, x, z);
    else if (index % 3 === 2) shadeTree(mesh, x, z);
    else palm(mesh, x, z, index);
  });
  // A raised kerb along every road edge shows where the car will be turned back.
  for (const [x, z, w, d] of scene.kerbs) block(mesh, x, 0, z, w, KERB_HEIGHT, d, kerb);
  for (const point of scene.dropPoints) houseGate(mesh, glow, point, scene.isRoad);

  if (scene.campus) {
    for (const { x, y: z, landmark } of scene.roundabouts) {
      if (landmark !== "flag") continue;
      slab(mesh, x - 2.4, z - 2.4, 4.8, 4.8, .06, "#9b9c80");
      block(mesh, x - .6, 0, z - .6, 1.2, .38, 1.2, ["#d3c7a6", "#a69a80"]);
      block(mesh, x - .07, .38, z - .07, .14, 5.2, .14, ["#e6e2ca", "#a2a290"]);
      const stripes = ["#a93745", "#f0e6ce", "#333c67", "#333c67", "#f0e6ce", "#a93745"];
      stripes.forEach((color, i) => block(mesh, x + .04, 4.35 + i * .17, z - .045, 1.52, .17, .09, [color, color]));
    }
    gate(mesh, scene.entry.x, scene.entry.y, "north-south");
    gate(mesh, scene.gate.x, scene.gate.y, "east-west");
    return { mesh, glow };
  }

  shop(mesh, glow, scene.shopLot);
  for (const { x, y: z, inner, landmark } of scene.roundabouts) {
    if (landmark === "tree") shadeTree(mesh, x, z, 2.6);
    else for (let pad = 0; pad < 7; pad++) {
      const angle = pad * 2.4;
      const reach = (inner - 3.2) * (.35 + (pad % 3) * .28);
      slab(mesh, x + Math.cos(angle) * reach - .45, z + Math.sin(angle) * reach - .45, .9, .9, .05, pad % 2 ? "#4c8a58" : "#f2a7b8");
    }
  }
  return { mesh, glow };
}

// Height of the rails under the roof that the bags hang from.
const RAIL_HEIGHT = 1.98;
// Where each bag hangs on the three-wheeler: five across the back and three down each side.
const bagSpots = [
  ...[-.66, -.33, 0, .33, .66].map((x, index) => ({ x, z: 1.76, tone: index % 4 })),
  ...[.66, 1.04, 1.42].flatMap((z, index) => [{ x: -.88, z, tone: (index + 1) % 4 }, { x: .88, z, tone: (index + 2) % 4 }]),
];

// A saleng: a motorcycle front, a cargo bed over the rear axle, and a striped roof with rails for
// the food bags. Nobody rides it; the box on the seat with the aerial is what takes the commands.
function salengMesh(braking) {
  const mesh = [];
  const body = ["#3d93b6", "#2b7a9c", "#236a88", "#2b7a9c"];
  const dark = ["#2b3038", "#20242b", "#262a32"];
  const post = ["#d9dde3", "#8d949e", "#aab0b9"];
  block(mesh, -.15, .30, -1.34, .30, .26, 1.70, dark);
  block(mesh, -.20, .56, -1.02, .40, .26, .56, body);
  block(mesh, -.23, .58, -.44, .46, .15, .66, ["#4a3a34", "#33272a", "#3d2f2c"]);
  block(mesh, -.05, .40, -1.44, .10, .72, .10, ["#aab0b9", "#6d747e"]);
  block(mesh, -.50, 1.08, -1.40, 1.00, .06, .07, dark);
  block(mesh, -.14, .86, -1.56, .28, .20, .12, ["#ffe6a7", "#fff3c4", "#b99a6a", "#8a7458"]);
  block(mesh, -.13, .66, -1.74, .26, .06, .70, body);
  block(mesh, -.17, .73, -.36, .34, .20, .30, ["#3a4150", "#2a2f3a", "#303644"]);
  block(mesh, .08, .93, -.14, .035, .82, .035, ["#cfd6e0", "#9aa3ae"]);
  block(mesh, .065, 1.75, -.155, .065, .065, .065, ["#ff6b57", "#ff4b3a"]);

  block(mesh, -.92, .30, .26, 1.84, .44, 1.56, body);
  block(mesh, -.84, .745, .34, 1.68, .012, 1.40, ["#1e4a5e"]);
  block(mesh, -.92, .52, 1.822, 1.84, .09, .02, ["#ffc94a", "#ffc94a", "#d9a12e", "#ffc94a"]);
  block(mesh, -.26, .345, 1.822, .52, .15, .022, ["#f4f1e8", "#f4f1e8", "#cfc8b8", "#f4f1e8"]);
  for (const x of [-.88, .66]) {
    block(mesh, x, .33, 1.822, .22, .14, .03,
      ["#ffb78b", "#a94a48", "#965252", braking ? "#ff856d" : "#c8443f"]);
  }
  for (const x of [-1.0, .86]) block(mesh, x, .68, .74, .14, .07, .76, body);

  for (const x of [-.90, .84]) {
    for (const z of [.30, 1.74]) block(mesh, x, .74, z, .06, 1.34, .06, post);
  }
  const stripes = 7;
  for (let stripe = 0; stripe < stripes; stripe++) {
    block(mesh, -1.02 + stripe * 2.04 / stripes, 2.08, .16, 2.04 / stripes, .07, 1.78,
      stripe % 2 ? ["#f4f1e8", "#d8d2c4", "#cfc8b8"] : ["#c8324f", "#9c2540", "#8e2039"]);
  }
  block(mesh, -.90, RAIL_HEIGHT, 1.74, 1.80, .04, .04, dark);
  for (const x of [-.90, .86]) block(mesh, x, RAIL_HEIGHT, .30, .04, .04, 1.48, dark);
  return mesh;
}

// One food bag, drawn from the knot it hangs by: string, knot, the air in the bag and the curry in it.
function bagMesh(curry) {
  const mesh = [];
  block(mesh, -.012, -.13, -.012, .024, .13, .024, ["#f4f1e8"]);
  block(mesh, -.035, -.165, -.035, .07, .045, .07, ["#f4f1e8", "#d8dde2"]);
  block(mesh, -.11, -.30, -.09, .22, .15, .18, ["#eef1f3", "#dfe5e9", "#cfd6dc", "#e6ebee"]);
  block(mesh, -.115, -.46, -.095, .23, .17, .19, curry);
  return mesh;
}

function dripMesh(curry) {
  const mesh = [];
  block(mesh, -.05, -.05, -.05, .1, .1, .1, curry);
  return mesh;
}

// A stretch of tyre mark on the road, lying along the way the car slid. Three of them, from fresh to
// nearly worn away: nothing in this view is see-through, so a mark fades by growing thinner and paler.
const skidTones = [[.26, "#1b1c26"], [.20, "#272833"], [.12, "#33333f"]];
function skidMesh([width, color]) {
  const mesh = [];
  slab(mesh, -width / 2, -.26, width, .52, .02, color);
  return mesh;
}

// A puff of dust thrown up by a sliding tyre, large when new and small as it thins out.
function dustMesh(size) {
  const mesh = [];
  block(mesh, -size / 2, -size / 2, -size / 2, size, size, size, ["#a4958f", "#877a79", "#6f6569"]);
  return mesh;
}

// The marker over the drop point: a ring on the road and a pin floating above it, tall enough to
// show over the roofs.
function ringMesh() {
  const mesh = [];
  const segments = 20;
  for (let segment = 0; segment < segments; segment++) {
    const from = segment * 2 * Math.PI / segments;
    const to = (segment + .72) * 2 * Math.PI / segments;
    const point = (angle, radius) => [Math.cos(angle) * radius, .08, Math.sin(angle) * radius];
    quad(mesh, point(from, 1.72), point(to, 1.72), point(to, 2.15), point(from, 2.15), segment % 2 ? "#ffc94a" : "#ffe7a8");
  }
  return mesh;
}

function pinMesh() {
  const mesh = [];
  const tip = [0, 0, 0];
  const corners = [[-.62, 1.5, -.62], [.62, 1.5, -.62], [.62, 1.5, .62], [-.62, 1.5, .62]];
  const shades = ["#ffc94a", "#e0a82e", "#ffd76e", "#bf8c22"];
  corners.forEach((corner, index) => {
    const next = corners[(index + 1) % 4];
    quad(mesh, tip, corner, next, tip, shades[index]);
    quad(mesh, [0, 2.2, 0], corner, next, [0, 2.2, 0], shades[(index + 2) % 4]);
  });
  return mesh;
}

// Light the car throws on the road ahead of it.
function headlightMesh() {
  const mesh = [];
  quad(mesh, [-.6, .055, -1.9], [.6, .055, -1.9], [3.6, .055, -14], [-3.6, .055, -14], "#1a1408");
  quad(mesh, [-.45, .06, -1.9], [.45, .06, -1.9], [1.9, .06, -8.5], [-1.9, .06, -8.5], "#221a0a");
  return mesh;
}

function beaconGlowMesh() {
  const mesh = [];
  slab(mesh, -2.6, -2.6, 5.2, 5.2, .07, SOFT_GLOW);
  slab(mesh, -1.7, -1.7, 3.4, 3.4, .075, WARM_GLOW);
  return mesh;
}

function carMesh(braking) {
  const mesh = [];
  block(mesh, -.99, .28, -1.80, 1.98, .58, 3.60,
    ["#5be0c3", "#499e94", "#3c9b90", "#4ecab1"]);
  block(mesh, -.83, .82, -1.62, 1.66, .16, .87, ["#82efd0", "#429c92"]);
  block(mesh, -.80, .85, -.51, 1.60, .55, 1.40, ["#83eacb", "#225365", "#39828a"]);
  block(mesh, -.88, .81, 1.20, 1.76, .14, .54, ["#73e6c8", "#469d96"]);
  quad(mesh, [-.67, .89, 1.18], [.67, .89, 1.18], [.67, 1.29, .896], [-.67, 1.29, .896],
    "#285569");
  block(mesh, -.94, .35, 1.79, 1.88, .18, .15, ["#56898b", "#273b46", "#3c5961"]);
  block(mesh, -.19, .53, 1.797, .38, .13, .023, ["#c9e3ce", "#849e9a", "#a1c1b4"]);
  for (const x of [-.86, .43]) {
    block(mesh, x, .60, 1.79, .43, .18, .046,
      [braking ? "#ffbe93" : "#ec9270", "#8c3b3f", "#8c3b3f", braking ? "#ff765b" : "#db584b"]);
    block(mesh, x + .06, .64, -1.815, .26, .14, .030, ["#ffe6a7", "#fff0ad", "#a3ba9d"]);
  }
  return mesh;
}

// Ground shadows are separate from the bodies so they stay flat while a body pitches and leans.
function shadowMesh(type) {
  const mesh = [];
  if (type === "car") {
    slab(mesh, -1.14, -1.82, 2.28, 3.83, .045, "#172829");
  } else {
    slab(mesh, -1.06, .14, 2.12, 1.86, .045, "#172829");
    slab(mesh, -.24, -1.78, .48, 1.95, .044, "#172829");
  }
  return mesh;
}

function rollingWheel(radius, width) {
  const mesh = [];
  const half = width / 2;
  for (let segment = 0; segment < 10; segment++) {
    const from = segment * Math.PI / 5;
    const to = (segment + 1) * Math.PI / 5;
    const point = (x, angle, r = radius) => [x, Math.cos(angle) * r, Math.sin(angle) * r];
    quad(mesh, point(-half, from), point(half, from), point(half, to), point(-half, to),
      segment % 2 ? "#2e3a47" : "#202832");
    for (const side of [-1, 1]) {
      const x = side * half;
      const hub = x + side * .014;
      quad(mesh, [x, 0, 0], point(x, from), point(x, to), [x, 0, 0], "#25303c");
      quad(mesh, [hub, 0, 0], point(hub, from, radius * .56), point(hub, to, radius * .56),
        [hub, 0, 0], segment % 5 === 0 ? "#c7a476" : "#516477");
    }
  }
  return mesh;
}

const pedestrianOutfits = [
  ["#eda576", "#bd6f50", "#3d5461", "#cb8a67"],
  ["#a6b5da", "#767ca9", "#4c495f", "#a36a58"],
  ["#f6d294", "#c49963", "#455462", "#d9a07a"],
];

function pedestrianMesh(outfit, stride) {
  const [shirt, shade, trousers, skin] = outfit;
  const mesh = [];
  slab(mesh, -.32, -.30, .68, .54, .040, "#293e3d");
  block(mesh, -.205, .55, -.13, .41, .57, .26, [shirt, shade, shade, shirt]);
  block(mesh, -.085, 1.11, -.082, .17, .12, .164, [skin]);
  block(mesh, -.14, 1.22, -.128, .28, .28, .256, [skin, skin, "#846352", skin]);
  block(mesh, -.145, 1.47, -.132, .29, .078, .264, ["#564a48", "#4c3f43"]);

  for (const side of [-1, 1]) {
    const step = side * stride;
    const legX = side < 0 ? -.176 : .027;
    const armX = side < 0 ? -.283 : .201;
    block(mesh, legX, .055, -.087 + step, .149, .51, .174, [trousers]);
    block(mesh, legX - .012, .029, -.137 + step, .173, .084, .224, ["#3d4148", "#2d3439"]);
    block(mesh, armX, .78, -.061 - step * .6, .082, .28, .122, [shirt, shade]);
    block(mesh, armX, .626, -.057 - step * .6, .082, .17, .116, [skin]);
  }
  return mesh;
}

function upload(gl, data) {
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
  return { buffer, count: data.length / 8 };
}

function pixelTexture(gl) {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

export function paintSpaceSky(canvas) {
  const context = canvas.getContext("2d");
  const { width, height } = canvas;
  const colors = ["#081026", "#101637", "#1b1a43", "#2c2051", "#3b2958", "#493262"];
  colors.forEach((color, index) => {
    const y = Math.floor(index * height / colors.length);
    context.fillStyle = color;
    context.fillRect(0, y, width, Math.ceil(height / colors.length) + 1);
  });
  for (let i = 0; i < 134; i++) {
    const x = (i * 73 + i * i * 3 + 19) % width;
    const y = (i * 41 + i * i + 11) % height;
    context.fillStyle = ["#9daaf6", "#d8c8e9", "#777eaf"][i % 3];
    context.fillRect(x, y, 1, 1);
    if (i % 19 === 0) {
      context.fillRect(x - 1, y, 3, 1);
      context.fillRect(x, y - 1, 1, 3);
    }
  }

  const planetX = Math.round(width * .565);
  const planetY = Math.round(height * .21);
  const radius = 13;
  for (let x = -24; x <= 24; x++) {
    const y = -.23 * x + 3;
    context.fillStyle = "#ab83d1";
    context.fillRect(planetX + x, Math.round(planetY + y), 1, 2);
  }
  for (let y = -radius; y <= radius; y++) {
    const half = Math.floor(Math.sqrt(radius ** 2 - y ** 2));
    context.fillStyle = ["#f3d5bd", "#deb2bc", "#bd90c9", "#846db1"][Math.floor((y + radius) / 7)];
    context.fillRect(planetX - half, planetY + y, half * 2 + 1, 1);
    context.fillStyle = "#5c4f93";
    context.fillRect(planetX + Math.round(half * .67), planetY + y, Math.ceil(half * .36), 1);
  }
  for (let x = -23; x <= 21; x++) {
    const y = Math.round(planetY - .23 * x + 4);
    context.fillStyle = "#ecd6ee";
    context.fillRect(planetX + x, y, 1, 1);
    context.fillStyle = "#ba94cf";
    context.fillRect(planetX + x, y + 1, 1, 1);
  }
}

export class ChaseView {
  constructor(canvas, vehicles) {
    this.canvas = canvas;
    this.wheelLayout = vehicles;
    const gl = this.gl = canvas.getContext("webgl", { antialias: false, alpha: true, premultipliedAlpha: false });
    if (!gl) return;
    const program = programFor(gl);
    gl.useProgram(program);
    const uniforms = ["Origin", "Yaw", "Roll", "Lean", "Camera", "Right", "Up", "Forward", "Focal", "Textured", "Road", "Haze"];
    this.locations = Object.fromEntries(uniforms.map((name) => [name, gl.getUniformLocation(program, "u" + name)]));
    this.attributes = ["Position", "Color", "Uv"].map((name) => gl.getAttribLocation(program, "a" + name));
    this.attributes.forEach((attribute) => gl.enableVertexAttribArray(attribute));
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(0, 0, 0, 0);

    const bodies = { tuktuk: salengMesh, car: carMesh };
    this.vehicles = Object.fromEntries(Object.entries(vehicles).map(([type, wheels]) => [type, {
      shadow: upload(gl, shadowMesh(type)),
      body: upload(gl, bodies[type](false)),
      brake: upload(gl, bodies[type](true)),
      wheels: wheels.map(({ radius, width }) => upload(gl, rollingWheel(radius, width))),
    }]));
    this.pedestrians = pedestrianOutfits.map((outfit) => [0, .155, 0, -.155]
      .map((stride) => upload(gl, pedestrianMesh(outfit, stride))));
    this.bags = curries.map((curry) => upload(gl, bagMesh(curry)));
    this.dripMeshes = curries.map((curry) => upload(gl, dripMesh(curry)));
    this.skidMeshes = skidTones.map((tone) => upload(gl, skidMesh(tone)));
    this.dustMeshes = [.17, .12, .07].map((size) => upload(gl, dustMesh(size)));
    this.ring = upload(gl, ringMesh());
    this.pin = upload(gl, pinMesh());
    this.headlight = upload(gl, headlightMesh());
    this.beaconGlow = upload(gl, beaconGlowMesh());
    this.surface = pixelTexture(gl);
    gl.uniform1i(this.locations.Road, 0);
  }

  setScene(surface, scene) {
    const gl = this.gl;
    this.scene = scene;
    if (this.city) gl.deleteBuffer(this.city.buffer);
    if (this.cityGlow) gl.deleteBuffer(this.cityGlow.buffer);
    if (this.ground) gl.deleteBuffer(this.ground.buffer);
    if (this.sign) {
      gl.deleteTexture(this.sign.texture);
      gl.deleteBuffer(this.sign.buffer);
    }
    this.sign = scene.entry ? entrySign(gl, scene.entry) : shopSign(gl, scene.shopLot);
    const { mesh, glow } = cityMesh(scene);
    this.city = upload(gl, mesh);
    this.cityGlow = upload(gl, glow);
    const ground = [];
    slab(ground, 0, 0, scene.width, scene.height, 0, WHITE, true);
    this.ground = upload(gl, ground);
    gl.bindTexture(gl.TEXTURE_2D, this.surface);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, surface);
  }

  // `roll` turns the mesh about its sideways axis (a spinning wheel, a body pitching nose up) and
  // `lean` about its forward axis (a body leaning to its left).
  drawMesh({ buffer, count }, textured, { x = 0, y = 0, z = 0, heading = 0, roll = 0, lean = 0 } = {}) {
    const gl = this.gl;
    const { Origin, Yaw, Roll, Lean, Textured } = this.locations;
    gl.uniform3f(Origin, x, y, z);
    gl.uniform2f(Yaw, Math.cos(heading), Math.sin(heading));
    gl.uniform2f(Roll, Math.cos(roll), Math.sin(roll));
    gl.uniform2f(Lean, Math.cos(lean), Math.sin(lean));
    gl.uniform1i(Textured, textured);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.vertexAttribPointer(this.attributes[0], 3, gl.FLOAT, false, 32, 0);
    gl.vertexAttribPointer(this.attributes[1], 3, gl.FLOAT, false, 32, 12);
    gl.vertexAttribPointer(this.attributes[2], 2, gl.FLOAT, false, 32, 24);
    gl.drawArrays(gl.TRIANGLES, 0, count);
  }

  draw({
    x, z, heading, vehicleType, cameraHeading, wheelAngle, wheelRotations, braking, pedestrians, spaceTheme,
    pitch: bodyPitch = 0, lean = 0, shake = 0, pace = 0, time = 0,
    bags = { side: 0, fore: 0 }, drips = [], skids = [], dust = [], dropPoint = null,
  }) {
    const gl = this.gl;
    const width = this.canvas.width;
    const height = this.canvas.height;
    const { Camera, Right, Up, Forward, Focal, Haze } = this.locations;
    const sin = Math.sin(cameraHeading);
    const cos = Math.cos(cameraHeading);

    const tukTuk = vehicleType === "tuktuk";
    // The camera drops back and widens its view a little with speed.
    let distance = (tukTuk ? 6.85 : 6.55) + pace * .9;
    for (let probe = 2.8; probe < distance; probe += .32) {
      const atX = x - sin * probe;
      const atZ = z + cos * probe;
      if (this.scene.buildings.some(([bx, bz, w, d]) =>
        atX > bx - .21 && atX < bx + w + .21 && atZ > bz - .21 && atZ < bz + d + .21)) {
        distance = Math.max(2.6, probe - .39);
        break;
      }
    }

    const cameraHeight = (tukTuk ? 1.95 : 1.62) + distance * .25;
    const pitch = Math.atan2(cameraHeight - (tukTuk ? .73 : .58), distance + 9);
    const rise = Math.sin(pitch);
    const level = Math.cos(pitch);
    const focal = (width / height < 1 ? 1.30 : 1.68) * (1 - pace * .07);
    // An impact jolts the camera sideways and up for a moment.
    const joltSide = shake * .16 * Math.sin(time * 71);
    const joltUp = shake * .1 * Math.sin(time * 53 + 1.3);

    gl.viewport(0, 0, width, height);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniform3f(Camera, x - sin * distance + cos * joltSide, cameraHeight + joltUp, z + cos * distance + sin * joltSide);
    gl.uniform3f(Right, cos, 0, sin);
    gl.uniform3f(Up, sin * rise, level, -cos * rise);
    gl.uniform3f(Forward, sin * level, -rise, -cos * level);
    gl.uniform2f(Focal, focal * height / width, focal);
    const dusk = this.scene.dusk;
    if (spaceTheme) gl.uniform3f(Haze, .26, .21, .40);
    else if (this.scene.campus) gl.uniform3f(Haze, .70, .71, .59);
    else gl.uniform3f(Haze, .36, .25, .35);
    this.drawMesh(this.city, false);
    this.drawMesh(this.ground, true);
    if (this.sign) {
      gl.bindTexture(gl.TEXTURE_2D, this.sign.texture);
      this.drawMesh(this.sign, true);
      gl.bindTexture(gl.TEXTURE_2D, this.surface);
    }
    // `worn` runs from 0 for a fresh tyre mark or puff of dust to 1 for one about to go.
    for (const mark of skids) {
      this.drawMesh(this.skidMeshes[Math.min(2, Math.floor(mark.worn * 3))], false, { x: mark.x, z: mark.y, heading: mark.heading });
    }
    for (const person of pedestrians) {
      const phase = Math.floor(person.walked / .23) % 4;
      this.drawMesh(this.pedestrians[person.outfit][phase], false,
        { x: person.x, z: person.y, heading: person.heading });
    }
    const vehicleCos = Math.cos(heading);
    const vehicleSin = Math.sin(heading);
    const model = this.vehicles[vehicleType];
    this.drawMesh(model.shadow, false, { x, z, heading });
    this.drawMesh(braking ? model.brake : model.body, false, { x, z, heading, roll: bodyPitch, lean });
    this.wheelLayout[vehicleType].forEach((wheel, index) => {
      this.drawMesh(model.wheels[index], false, {
        x: x + wheel.x * vehicleCos - wheel.z * vehicleSin,
        y: wheel.radius,
        z: z + wheel.x * vehicleSin + wheel.z * vehicleCos,
        heading: heading + (wheel.steers ? wheelAngle : 0), roll: wheelRotations[index],
      });
    });

    if (tukTuk) {
      // Each bag hangs from its own spot on the rails, which pitch and lean with the body.
      const pitchCos = Math.cos(bodyPitch);
      const pitchSin = Math.sin(bodyPitch);
      const leanCos = Math.cos(lean);
      const leanSin = Math.sin(lean);
      bagSpots.forEach((spot, index) => {
        const rolledY = RAIL_HEIGHT * pitchCos - spot.z * pitchSin;
        const localZ = RAIL_HEIGHT * pitchSin + spot.z * pitchCos;
        const localX = spot.x * leanCos - rolledY * leanSin;
        const localY = spot.x * leanSin + rolledY * leanCos;
        // No two bags swing quite alike, and on the move they never hang dead still.
        const share = .8 + (index * .618 % 1) * .4;
        const idle = pace * .05 * Math.sin(time * 5.3 + index * 1.7);
        this.drawMesh(this.bags[spot.tone], false, {
          x: x + localX * vehicleCos - localZ * vehicleSin, y: localY,
          z: z + localX * vehicleSin + localZ * vehicleCos,
          heading, roll: bodyPitch + bags.fore * share + idle, lean: lean + bags.side * share + idle * .6,
        });
      });
    }
    for (const drip of drips) this.drawMesh(this.dripMeshes[drip.tone], false, { x: drip.x, y: drip.y, z: drip.z, heading: time * 9 });
    for (const puff of dust) {
      this.drawMesh(this.dustMeshes[Math.min(2, Math.floor(puff.worn * 3))], false, { x: puff.x, y: puff.y, z: puff.z, heading: puff.turn });
    }

    if (dropPoint) {
      this.drawMesh(this.ring, false, { x: dropPoint.x, z: dropPoint.y, heading: time * .8 });
      this.drawMesh(this.pin, false, { x: dropPoint.x, y: 5.2 + Math.sin(time * 3) * .28, z: dropPoint.y, heading: time * 1.7 });
    }

    // Light is drawn last and added to what is there: window glow, lanterns, the pool of light under
    // the marker and the headlight. It leaves the sky behind the scene untouched.
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
    gl.depthMask(false);
    gl.uniform3f(Haze, 0, 0, 0);
    if (this.cityGlow.count) this.drawMesh(this.cityGlow, false);
    if (dropPoint) this.drawMesh(this.beaconGlow, false, { x: dropPoint.x, z: dropPoint.y });
    if (dusk || spaceTheme) this.drawMesh(this.headlight, false, { x, z, heading });
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }
}
