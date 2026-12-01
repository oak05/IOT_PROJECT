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

function entrySign(gl, { x, y: z }) {
  const canvas = document.createElement("canvas");
  canvas.width = 224;
  canvas.height = 28;
  const context = canvas.getContext("2d");
  context.fillStyle = "#f3ddab";
  context.fillRect(0, 0, 224, 28);
  context.fillStyle = "#74394c";
  context.fillRect(2, 2, 220, 24);
  context.fillStyle = "#ffeed0";
  context.font = "bold 19px system-ui";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText("จุฬาลงกรณ์มหาวิทยาลัย", 112, 14);
  const texture = pixelTexture(gl);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
  const data = [];
  for (const side of [-1, 1]) {
    const face = z + side * .313;
    const left = x - side * 4.3;
    const right = x + side * 4.3;
    quad(data, [left, 4.13, face], [right, 4.13, face], [right, 3.42, face], [left, 3.42, face], WHITE, true);
  }
  return { ...upload(gl, data), texture };
}

function cityMesh(scene) {
  const mesh = [];
  if (scene.campus) slab(mesh, -130, -130, scene.width + 260, scene.height + 260, -.04, "#777e56");
  else slab(mesh, -130, -130, 368, 330, -.04, "#455e52");
  for (const item of scene.buildings) building(mesh, item, scene.roofColors);
  for (const item of scene.obstacles) obstacle(mesh, item);
  for (const [x, z] of scene.treeSpots) tree(mesh, x, z);
  // A raised kerb along every road edge shows where the car will be turned back.
  for (const [x, z, w, d] of scene.kerbs) block(mesh, x, 0, z, w, KERB_HEIGHT, d, ["#c9c0a2", "#8d8870", "#a39c82"]);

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
    gate(mesh, scene.goal.x, scene.goal.y, "east-west");
    return mesh;
  }

  const { x, y: z } = scene.goal;
  for (const side of [-1, 1]) {
    block(mesh, x + side * 2.2 - .13, 0, z - .11, .26, 2.63, .22, ["#e8b878", "#8f7556"]);
  }
  block(mesh, x - 2.25, 2.49, z - .12, 4.5, .68, .24, ["#eaba78", "#594c47"]);
  for (let col = 0; col < 10; col++) {
    const left = x - 2.17 + col * .43;
    for (const face of [z - .125, z + .125]) {
      const y = 2.54 + (col % 2) * .27;
      quad(mesh, [left, y, face], [left + .41, y, face], [left + .41, y + .27, face],
        [left, y + .27, face], "#ffe9ad");
    }
  }
  return mesh;
}

function tukTukMesh(braking) {
  const mesh = [];
  const body = ["#4ba9be", "#2a8098", "#225f78", "#358da3"];
  const post = ["#f9c676", "#a2725b", "#c49470"];
  block(mesh, -.92, .25, -.59, 1.84, .48, 2.34, body);
  block(mesh, -.48, .28, -1.38, .96, .34, 1.18, body);
  block(mesh, -.31, .48, -1.75, .62, .39, .47, body);
  block(mesh, -.41, .7, -1.3, .82, .47, .31, ["#62b5c1", "#36798e", "#316a81"]);
  block(mesh, -.49, 1.14, -1.20, .98, .086, .13, ["#243741", "#354a55"]);
  block(mesh, -.17, .69, -1.768, .34, .17, .039, ["#fce2a4", "#fff0b4", "#ba8b64"]);
  block(mesh, -.88, .6, 1.724, 1.76, .15, .063, ["#f7bd69", "#d88650", "#c07755", "#eea05d"]);
  block(mesh, -.87, .44, 1.747, 1.74, .16, .108, ["#273f58", "#294961", "#1e3449"]);
  block(mesh, -.22, .49, 1.867, .44, .21, .035, ["#f8d89b", "#c69457", "#b3805c", "#f0ca7f"]);
  block(mesh, -.14, .57, 1.905, .28, .046, .018, ["#423c50"]);
  for (const x of [-.81, .60]) {
    block(mesh, x, .54, 1.863, .21, .14, .03,
      ["#ffb78b", "#a94a48", "#965252", braking ? "#ff856d" : "#db5b54"]);
  }

  block(mesh, -.74, .78, .15, 1.48, .24, .86, ["#d37e61", "#885965", "#925b66"]);
  block(mesh, -.74, .94, .1, 1.48, .43, .18, ["#df9475", "#a86262", "#9c636c"]);
  for (const x of [-.84, .765]) {
    for (const z of [-.66, 1.56]) {
      block(mesh, x, .69, z, .078, 1.43, .083, post);
    }
    block(mesh, x, .92, .17, .079, .096, 1.42, ["#e4a473", "#a97462", "#cb825b"]);
  }
  block(mesh, -.93, 2.04, -.80, 1.86, .12, 2.54, ["#607eac", "#355a89", "#294b72", "#38577c"]);
  block(mesh, -.82, 2.15, -.70, 1.64, .106, 2.35, ["#7993bc", "#4e70a0", "#42618b"]);
  block(mesh, -.94, 2.035, 1.713, 1.88, .075, .073, post);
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
    slab(mesh, -1.14, -1.82, 2.28, 3.83, .045, "#263b3c");
  } else {
    slab(mesh, -.94, -.81, 1.93, 2.67, .045, "#263b3c");
    slab(mesh, -.37, -1.76, .79, 1.24, .044, "#263b3c");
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

    const bodies = { tuktuk: tukTukMesh, car: carMesh };
    this.vehicles = Object.fromEntries(Object.entries(vehicles).map(([type, wheels]) => [type, {
      shadow: upload(gl, shadowMesh(type)),
      body: upload(gl, bodies[type](false)),
      brake: upload(gl, bodies[type](true)),
      wheels: wheels.map(({ radius, width }) => upload(gl, rollingWheel(radius, width))),
    }]));
    this.pedestrians = pedestrianOutfits.map((outfit) => [0, .155, 0, -.155]
      .map((stride) => upload(gl, pedestrianMesh(outfit, stride))));
    this.surface = pixelTexture(gl);
    gl.uniform1i(this.locations.Road, 0);
  }

  setScene(surface, scene) {
    const gl = this.gl;
    this.scene = scene;
    if (this.city) gl.deleteBuffer(this.city.buffer);
    if (this.ground) gl.deleteBuffer(this.ground.buffer);
    if (this.sign) {
      gl.deleteTexture(this.sign.texture);
      gl.deleteBuffer(this.sign.buffer);
    }
    this.sign = scene.entry ? entrySign(gl, scene.entry) : null;
    this.city = upload(gl, cityMesh(scene));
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
    if (spaceTheme) gl.uniform3f(Haze, .26, .21, .40);
    else if (this.scene.campus) gl.uniform3f(Haze, .70, .71, .59);
    else gl.uniform3f(Haze, .53, .61, .62);
    this.drawMesh(this.city, false);
    this.drawMesh(this.ground, true);
    if (this.sign) {
      gl.bindTexture(gl.TEXTURE_2D, this.sign.texture);
      this.drawMesh(this.sign, true);
      gl.bindTexture(gl.TEXTURE_2D, this.surface);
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
  }
}
