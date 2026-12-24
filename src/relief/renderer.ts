import { SUN, type Sun } from "./lamp";
import { noise } from "./plaster";
import { SIDES, type Side } from "./tiles";

/*
 * Draws the raised words: real heights, one sun, and shadows that fall across the page and over lower tiles.
 * It paints only shadow, glow and tiles. The page itself shows through from CSS, so there is no seam at the edges.
 *
 * Pass 1 writes every tile's height, and the colour of its sides, into small maps.
 * Pass 2 shades the page and the tile tops. Each pixel looks toward the sun through the height map for something in the way.
 */

export interface Shape {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Height in px. Negative is sunk into the page. */
  z: number;
  side: Side;
  /** 0 to 1: how strongly the top takes the colour of its sides */
  tint: number;
  /** While it goes from one kind to another: the colour in between */
  colour?: RGB;
}

export type RGB = readonly [number, number, number];
export interface Palette {
  tile: RGB;
  /** The top of the tallest tile. In the dark, what stands higher catches more light. */
  tall: RGB;
  tileShade: RGB;
  shade: RGB;
  shadeAlpha: number;
  /** The page itself, as in THEME_VARS. The canvas is clear there, but has to know what it lets through. */
  ground: RGB;
  /** How much light the coloured sides throw back, 1 as in the render */
  glow: number;
  /** 1 in the dark: the page throws no light back, and the words on it stay clear however little of the sky is left */
  ember: number;
  ink: RGB;
  sides: Record<Side, RGB>;
}
/** Where the page is looked at from. Angles in radians */
export interface Eye {
  x: number;
  y: number;
  zoom: number;
  turn: number;
  pitch: number;
}
const rgb = (hex: string): RGB => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as unknown as RGB;
export const PALETTES: Record<"light" | "dark", Palette> = {
  light: {
    tile: rgb("#f6f3f0"), tall: rgb("#f6f3f0"), tileShade: rgb("#aeaeb8"), shade: rgb("#8b919f"), shadeAlpha: 0.72, ground: rgb("#d8d7d7"), glow: 1, ember: 0, ink: rgb("#17191c"),
    sides: { surprise: rgb("#ff7a45"), fork: rgb("#5f7ef2"), human: rgb("#7c8798"), override: rgb("#ee3f78"), splice: rgb("#e0a020"), active: rgb("#3566ee") },
  },
  dark: {
    tile: rgb("#353a40"), tall: rgb("#626973"), tileShade: rgb("#282c31"), shade: rgb("#07080a"), shadeAlpha: 0.78, ground: rgb("#25282c"), glow: 0.8, ember: 1, ink: rgb("#eceef0"),
    sides: { surprise: rgb("#ff6a2a"), fork: rgb("#5b82ff"), human: rgb("#93a3ba"), override: rgb("#ff4d88"), splice: rgb("#e6a52a"), active: rgb("#6f9dff") },
  },
};

/** Heights are stored in the colour map as a share of this */
const FULL = 48;
const STRIDE = 12;
/** What a point in shadow still gets from the sky, as a share of full light */
const SKY = "0.38";

const TILE_VS = `#version 300 es
layout(location=0) in vec2 corner;
layout(location=1) in vec4 box;
layout(location=2) in vec4 body; // height, radius, tint, -
layout(location=3) in vec4 side;
uniform vec2 size;
uniform float flip;
out vec2 at; flat out vec4 vBox; flat out vec4 vBody; flat out vec4 vSide;
void main(){
  vec2 p = box.xy - 1.5 + corner * (box.zw + 3.);
  at = p; vBox = box; vBody = body; vSide = side;
  gl_Position = vec4((p / size * 2. - 1.) * vec2(1., flip), 0., 1.);
}`;
const SDF = `
float outside(vec2 p, vec4 b, float r){ vec2 q = abs(p - b.xy - b.zw * .5) - b.zw * .5 + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }`;
const HEIGHT_FS = `#version 300 es
precision highp float;
in vec2 at; flat in vec4 vBox; flat in vec4 vBody; flat in vec4 vSide;
layout(location=0) out vec4 height; layout(location=1) out vec4 colour;
${SDF}
void main(){
  float cover = clamp(.5 - outside(at, vBox, vBody.y), 0., 1.);
  if (cover <= 0.) discard;
  height = vec4(vBody.x * cover, cover, 0., 1.);
  float e = clamp(vBody.x / ${FULL.toFixed(1)}, 0., 1.) * cover;
  colour = vec4(vSide.rgb * e, e);
}`;
const LIGHT = `
uniform sampler2D heights, colours, grain;
uniform vec2 size, sun;
uniform float drop, top, glow, shadeAlpha, ember;
uniform vec3 shade, ink, ground;
uniform float inked;
uniform sampler2D words;
/** The words themselves, when the page is seen from the side and the real text is hidden */
vec4 printed(vec4 c, vec2 p){
  if (inked <= 0.) return c;
  float a = texture(words, p / size).a;
  return c * (1. - a) + vec4(ink, 1.) * a;
}
/** Closer than this a tile would find itself in the way. */
const float NEAR = 1.25;
/** How much a look of length s toward the sun is blocked, and by what margin: below 0 it passes, by about that many blurs */
vec2 look(vec2 p, float z, float s){
  float wide = .8 + .085 * s;
  vec2 h = textureLod(heights, (p + sun * s) / size, log2(wide)).rg;
  float over = (h.r / max(h.g, .02) - z - s * drop) / wide - mix(.4, 0., ember); // which side of the edge the words can spare
  return vec2(clamp(h.g * 1.15 - .075, 0., 1.) * smoothstep(-.5, .5, over), min(over, h.g * 2. - 1.));
}
/**
 * 0 in the sun to 1 in full shadow, for a point at height z. The sun has a width, so the look toward it is a cone:
 * the further along, the coarser the map it reads, and the softer the shadow.
 */
float blocked(vec2 p, float z){
  float far = (top - z) / drop;
  if (far <= 0.) return 0.;
  float o = 0., s = NEAR, stride = max(1.3, far / 38.), best = -9., at = NEAR;
  for (int i = 0; i < 40; i++) {
    if (s > far || o > .99) break;
    vec2 l = look(p, z, s);
    o = max(o, l.x);
    if (l.y > best) { best = l.y; at = s; }
    s += stride;
  }
  // Those steps are coarser than an edge is sharp, so close to one, home in on it. Otherwise edges and corners come out jagged.
  if (o < .99 && best > -2.) for (int i = 0; i < 3; i++) {
    stride *= .5;
    vec2 a = look(p, z, max(NEAR, at - stride)), b = look(p, z, at + stride);
    o = max(o, max(a.x, b.x));
    if (max(a.y, b.y) > best) { best = max(a.y, b.y); at = a.y > b.y ? max(NEAR, at - stride) : at + stride; }
  }
  return o;
}
/**
 * Lays shadow over a premultiplied colour, then two things that a real page does and a flat shadow does not, both fitted to
 * a render of this very page (studio/). Neighbours that stand taller hide part of the sky, which darkens gaps and the feet
 * of tiles. And coloured sides in the sun throw their light back, onto what lies up and left of them.
 * \`own\` is the colour of the thing itself in the open, and \`under\` what shows through where this layer is clear.
 */
vec4 lit(vec4 c, vec2 p, float z, float dark, vec3 shadeColour, float strength, vec3 own, vec3 under){
  vec2 near = textureLod(heights, p / size, 2.6).rg;
  float foot = clamp((near.r - z * near.g) / 15., 0., 1.);
  float a = max(dark, foot * .3 * (1. - ember)) * strength;
  c = c * (1. - a) + vec4(shadeColour, 1.) * a;
  if (ember > 0.) {
    vec2 round = textureLod(heights, p / size, 4.5).rg;
    float walls = max(0., round.r - z * round.g) / 11.3, share = ${SKY} / (${SKY} + (1. - ${SKY}) * (1. - dark));
    // Between two tiles that all but touch, next to nothing of the sky is left. Ones that hardly stand hide none of it.
    vec2 by = textureLod(heights, p / size, 1.3).rg;
    float gap = z != 0. ? 0. : smoothstep(.55, .85, by.g) * .85 * min(1., abs(by.r) / max(by.g, .02) / 1.2);
    float hidden = 1. - pow(1. - max(gap, share * walls / (1. + walls)), .4545);
    c = c * (1. - hidden) + vec4(0., 0., 0., hidden);
  } else {
    // A pale page shows the colour of the far sides in their own shadow. Darker than this and the words on it lose contrast.
    vec4 lo = textureLod(colours, (p + sun * 5.) / size, 2.4) * .6 + textureLod(colours, (p + sun * 14.) / size, 3.6) * .5;
    vec2 zl = textureLod(heights, (p + sun * 8.) / size, 2.8).rg;
    float w = min(.38, lo.a * clamp(1. - z / max(zl.r / max(zl.g, .06), 1.), 0., 1.) * 1.25) * dark;
    if (lo.a > .002) c = c * (1. - w) + vec4(lo.rgb / lo.a * .55, 1.) * w;
  }
  // What a side throws back, close by and further off
  vec2 q = (p - sun * 8.) / size, r = (p - sun * 20.) / size;
  vec4 b = textureLod(colours, q, 3.) * mix(.9, .1 * ember, dark), w = textureLod(colours, r, 5.) * mix(1.25, mix(.25, .75, ember), dark);
  if (z > 0.) { // only from what stands higher
    vec2 hb = textureLod(heights, q, 3.).rg, hw = textureLod(heights, r, 5.).rg;
    b *= clamp(1. - z / max(hb.r / max(hb.g, .06), 1.), 0., 1.) * mix(1.4, .5, ember);
    w *= clamp(1. - z / max(hw.r / max(hw.g, .06), 1.), 0., 1.) * mix(1.2, .4, ember);
  }
  b = (b + w) * glow;
  if (b.a > .002) {
    vec3 now = c.rgb + under * (1. - c.a);
    vec3 then = pow(pow(now, vec3(2.2)) + pow(own, vec3(2.2)) * pow(b.rgb / b.a, vec3(2.2)) * b.a, vec3(.4545));
    then = min(vec3(1.), then / mix(1., max(1., max(then.r, max(then.g, then.b))), .4)); // what is brighter than white keeps its hue
    vec3 more = (then - under) / (1.001 - under);
    c.a = clamp(max(c.a, max(more.r, max(more.g, more.b))), 0., 1.);
    c.rgb = then - under * (1. - c.a);
  }
  return c;
}`;
/** The page seen from the side. At no turn and no pitch this is exactly the flat view, so the one can glide into the other. */
const EYE = `
uniform vec4 turn; // cos and sin of the turn, cos and sin of the pitch
uniform vec3 eye;  // the point of the page in the middle of the view, and the zoom
uniform vec2 view;
vec4 seen(vec3 p){
  vec2 q = p.xy - eye.xy;
  q = vec2(turn.x * q.x + turn.y * q.y, turn.x * q.y - turn.y * q.x);
  vec2 s = vec2(q.x, q.y * turn.z - p.z * turn.w) * eye.z / view;
  return vec4(s * vec2(2., -2.), -(q.y * turn.w + p.z * turn.z) / 8000., 1.);
}`;
/** One tile as a solid: a ring of points around its rounded outline, at the foot and at the top */
const SOLID_VS = `#version 300 es
layout(location=0) in vec4 ring; // direction out of the corner, and which corner
layout(location=1) in vec4 box; layout(location=2) in vec4 body; layout(location=3) in vec4 side;
layout(location=4) in float up;
out vec2 at; flat out vec4 vBox; flat out vec4 vBody; flat out vec4 vSide; out vec3 vOut; // the way out, and height as a share
${EYE}
void main(){
  at = box.xy + box.zw * .5 + ring.zw * (box.zw * .5 - body.y) + ring.xy * body.y;
  vBox = box; vBody = body; vSide = side; vOut = vec3(ring.xy, up);
  gl_Position = seen(vec3(at, body.x * up));
}`;
const SIDE_FS = `#version 300 es
precision highp float;
flat in vec4 vSide; flat in vec4 vBody; in vec3 vOut; out vec4 c;
uniform vec2 sun;
void main(){
  float lit = max(0., dot(vOut.xy, sun));
  vec3 k = pow(vSide.rgb, vec3(1.3, 1.3, 1.9)); // deeper than the light it throws
  c = vec4(k * (.78 + .32 * lit) * (.78 + .22 * smoothstep(0., .7, vOut.z)) + .03, 1.);
}`;
const FLOOR_VS = `#version 300 es
layout(location=0) in vec2 corner; uniform vec2 size; out vec2 at;
${EYE}
void main(){ at = corner * size; gl_Position = seen(vec3(at, 0.)); }`;
const PAGE_VS = `#version 300 es
layout(location=0) in vec2 corner; uniform vec2 size; out vec2 at;
void main(){ at = corner * size; gl_Position = vec4(corner * vec2(2., -2.) + vec2(-1., 1.), 0., 1.); }`;
const PAGE_FS = `#version 300 es
precision highp float;
in vec2 at; out vec4 c;
${LIGHT}
void main(){
  if (textureLod(heights, at / size, 6.).g + textureLod(heights, (at + sun * 48.) / size, 6.).g <= 0.) { c = printed(vec4(0.), at); return; }
  float z = min(0., textureLod(heights, at / size, 0.).r);
  c = lit(vec4(0.), at, z, blocked(at, z), shade, shadeAlpha, ground, ground);
  if (z < 0.) { float a = .05 * min(1., -z); c = c * (1. - a) + vec4(shade, 1.) * a; }
  c = printed(c, at);
}`;
const TOP_FS = `#version 300 es
precision highp float;
in vec2 at; flat in vec4 vBox; flat in vec4 vBody; flat in vec4 vSide; out vec4 c;
uniform vec3 tile, tall, tileShade;
uniform float scale, solid;
${SDF}
${LIGHT}
void main(){
  float d = outside(at, vBox, vBody.y);
  float cover = clamp(.5 - d * scale, 0., 1.) * clamp(vBody.x / 1.2, 0., 1.);
  cover = max(cover, solid);
  if (cover <= 0.) discard;
  float z = vBody.x;
  float high = clamp(z / ${FULL.toFixed(1)}, 0., 1.);
  vec3 base = mix(mix(tile, tall, high), vSide.rgb, vBody.z * .26);
  // The edge is rounded by 2px, and the glaze of the sides comes over it: the taller the word, the further.
  vec2 e = vec2(.6, 0.);
  vec2 n = vec2(outside(at + e.xy, vBox, vBody.y) - outside(at - e.xy, vBox, vBody.y), outside(at + e.yx, vBox, vBody.y) - outside(at - e.yx, vBox, vBody.y)) / 1.2;
  float bend = max(.01, min(2., z * .6)), in_ = clamp(-d, 0., bend), across = 1. - in_ / bend;
  vec3 facing = vec3(n * across, sqrt(1. - across * across)), to = normalize(vec3(sun, drop));
  float sunny = max(0., dot(facing, to)) / to.z, dome = ${SKY} * (.5 + .5 * facing.z);
  float dark = blocked(at, z);
  // A pale page lights the shady side from below. On a tile as narrow as an "l" the edge lies behind the letter, so there it stays faint.
  float back = .3 * across * (1. - ember), narrow = mix(smoothstep(8., 14., vBox.z), 1., ember);
  base *= mix(1., pow(dome + back + (1. - ${SKY}) * sunny, .4545), mix(.3, 1., narrow));
  base *= 1. + (textureLod(grain, at / 96., 0.).r - .5) * .016;
  vec4 q = lit(vec4(min(base, 1.), 1.), at, z, dark, tileShade * mix(vec3(1.), vSide.rgb, vBody.z * .2), .92, min(base, 1.), vec3(0.));
  float lap = bend * (1. - cos(1.5708 * (.12 + .55 * high)));
  float light = dome + back + (1. - ${SKY}) * sunny * (1. - dark);
  q.rgb = mix(q.rgb, pow(min(pow(vSide.rgb, vec3(2.2)) * light + .06 * (1. - ember), 1.), vec3(.4545)), clamp((lap - in_) * scale + .5, 0., 1.) * min(1., lap * scale * 1.5) * narrow);
  c = printed(vec4(min(q.rgb, 1.), 1.), at) * cover;
}`;

export class ReliefRenderer {
  readonly canvas = document.createElement("canvas");
  private gl: WebGL2RenderingContext;
  private programs: { height: WebGLProgram; page: WebGLProgram; top: WebGLProgram; side?: WebGLProgram };
  private uniforms = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  private buffer: WebGLBuffer;
  private tiles: WebGLVertexArrayObject;
  private quad: WebGLVertexArrayObject;
  private maps: { frame: WebGLFramebuffer; height: WebGLTexture; colour: WebGLTexture; w: number; h: number } | null = null;
  private grain: WebGLTexture;
  private data = new Float32Array(STRIDE * 256);
  private w = 0;
  private h = 0;
  private scale = 1;
  private view = { w: 0, h: 0 };

  private ring: { foot: WebGLVertexArrayObject; count: number } | null = null;
  private words: WebGLTexture | null = null;
  /** What the maps hold at the moment, so that the light can change without making them again */
  private made: { palette: Palette; sunk: number; up: number; top: number; eye?: Eye } | null = null;

  /**
   * One of these draws the page from above, behind the real text. A second one, `solid`, draws it from the side.
   * Throws when the browser cannot do this. Weft then keeps its flat colour washes.
   */
  constructor(solid = false) {
    const gl = this.canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: solid, depth: solid, stencil: false, powerPreference: "low-power" });
    if (!gl) throw new Error("no WebGL2");
    this.gl = gl;
    if (!gl.getExtension("EXT_color_buffer_half_float") && !gl.getExtension("EXT_color_buffer_float")) throw new Error("no half-float targets");
    this.programs = solid
      ? { height: this.program(TILE_VS, HEIGHT_FS), page: this.program(FLOOR_VS, PAGE_FS), top: this.program(SOLID_VS, TOP_FS), side: this.program(SOLID_VS, SIDE_FS) }
      : { height: this.program(TILE_VS, HEIGHT_FS), page: this.program(PAGE_VS, PAGE_FS), top: this.program(TILE_VS, TOP_FS) };

    const corners = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    const corner = () => {
      gl.bindBuffer(gl.ARRAY_BUFFER, corners);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    };
    this.quad = gl.createVertexArray();
    gl.bindVertexArray(this.quad);
    corner();
    this.tiles = gl.createVertexArray();
    gl.bindVertexArray(this.tiles);
    corner();
    this.buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    for (let i = 0; i < 3; i++) {
      gl.enableVertexAttribArray(i + 1);
      gl.vertexAttribPointer(i + 1, 4, gl.FLOAT, false, STRIDE * 4, i * 16);
      gl.vertexAttribDivisor(i + 1, 1);
    }
    if (solid) this.ring = this.makeRing();
    gl.bindVertexArray(null);
    this.grain = this.texture(gl.R8, gl.RED, gl.UNSIGNED_BYTE, 128, 128, Uint8Array.from(noise(128, [[32, 0.55], [64, 0.35], [128, 0.1]]), (v) => v * 255), gl.LINEAR);
  }

  private makeRing() {
    const { gl } = this;
    const steps = 5;
    const points: number[] = [];
    for (let q = 0; q <= 4; q++) {
      for (let i = 0; i <= (q === 4 ? 0 : steps); i++) {
        const a = ((q + i / steps) * Math.PI) / 2;
        const corner = [[1, 1], [-1, 1], [-1, -1], [1, -1]][q % 4];
        for (const up of [0, 1]) points.push(Math.cos(a), Math.sin(a), corner[0], corner[1], up);
      }
    }
    const foot = gl.createVertexArray();
    gl.bindVertexArray(foot);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(points), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 20, 0);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 1, gl.FLOAT, false, 20, 16);
    // The top is the same ring without its foot, filled as a fan.
    const count = points.length / 5;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, Uint16Array.from({ length: count / 2 }, (_, i) => i * 2 + 1), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    for (let i = 1; i <= 3; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribDivisor(i, 1);
    }
    return { foot, count };
  }

  /** The words as a picture as large as the maps, for the view from the side */
  print(picture: HTMLCanvasElement) {
    const { gl } = this;
    this.words ??= gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.words);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const sharp = gl.getExtension("EXT_texture_filter_anisotropic");
    if (sharp) gl.texParameterf(gl.TEXTURE_2D, sharp.TEXTURE_MAX_ANISOTROPY_EXT, 8);
  }

  private program(vs: string, fs: string): WebGLProgram {
    const { gl } = this;
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p) ?? "link");
    this.uniforms.set(p, new Map());
    return p;
  }

  private at(p: WebGLProgram, name: string) {
    const m = this.uniforms.get(p)!;
    if (!m.has(name)) m.set(name, this.gl.getUniformLocation(p, name));
    return m.get(name)!;
  }

  private texture(internal: number, format: number, type: number, w: number, h: number, data: Uint8Array | null, min: number): WebGLTexture {
    const { gl } = this;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const wrap = data ? gl.REPEAT : gl.CLAMP_TO_EDGE;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    return t;
  }

  get lost() {
    return this.gl.isContextLost();
  }

  /** Size of the page in the maps. The canvas is as large, unless the page is seen from the side through a smaller one. */
  resize(w: number, h: number, scale: number, view = { w, h }) {
    const wide = Math.round(view.w * scale);
    const high = Math.round(view.h * scale);
    if (this.canvas.width !== wide || this.canvas.height !== high) {
      this.canvas.width = wide;
      this.canvas.height = high;
      this.canvas.style.width = `${view.w}px`;
      this.canvas.style.height = `${view.h}px`;
    }
    this.view = view;
    if (w === this.w && h === this.h && scale === this.scale) return;
    const { gl } = this;
    this.w = w;
    this.h = h;
    this.scale = scale;
    if (this.maps) {
      gl.deleteTexture(this.maps.height);
      gl.deleteTexture(this.maps.colour);
      gl.deleteFramebuffer(this.maps.frame);
    }
    const height = this.texture(gl.RG16F, gl.RG, gl.HALF_FLOAT, w, h, null, gl.LINEAR_MIPMAP_LINEAR);
    const colour = this.texture(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, w, h, null, gl.LINEAR_MIPMAP_LINEAR);
    const frame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, height, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, colour, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    this.maps = { frame, height, colour, w, h };
    this.made = null;
  }

  draw(shapes: Shape[], palette: Palette, radius: number, sun: Sun = SUN, eye?: Eye) {
    const { gl, maps, w, h } = this;
    if (!maps || gl.isContextLost()) return;
    // Sunken shapes first: they replace the page, and raised ones then stand over them.
    const order = [...shapes.filter((s) => s.z < 0), ...shapes.filter((s) => s.z > 0)];
    const pits = order.findIndex((s) => s.z > 0);
    const sunk = pits < 0 ? order.length : pits;
    if (this.data.length < order.length * STRIDE) this.data = new Float32Array(order.length * STRIDE * 2);
    let top = 0;
    order.forEach((s, i) => {
      top = Math.max(top, s.z);
      this.data.set([s.x, s.y, s.w, s.h, s.z, Math.min(radius, s.w / 2, s.h / 2), s.tint, SIDES.indexOf(s.side), ...(s.colour ?? palette.sides[s.side]), 1], i * STRIDE);
    });
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.data.subarray(0, order.length * STRIDE), gl.DYNAMIC_DRAW);

    gl.bindFramebuffer(gl.FRAMEBUFFER, maps.frame);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.programs.height);
    gl.uniform2f(this.at(this.programs.height, "size"), w, h);
    gl.uniform1f(this.at(this.programs.height, "flip"), 1); // the maps read from top to bottom, the screen from bottom to top
    gl.bindVertexArray(this.tiles);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    this.instances(0, sunk);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.MAX);
    this.instances(sunk, order.length - sunk);
    gl.blendEquation(gl.FUNC_ADD);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, maps.colour);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, maps.height);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.made = { palette, sunk, up: order.length - sunk, top, eye };
    this.relight(sun);
  }

  private instances(from: number, n: number, what: "flat" | "sides" | "top" = "flat") {
    const { gl } = this;
    if (!n) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    for (let i = 0; i < 3; i++) gl.vertexAttribPointer(i + 1, 4, gl.FLOAT, false, STRIDE * 4, from * STRIDE * 4 + i * 16);
    if (what === "flat") gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
    else if (what === "sides") gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, this.ring!.count, n);
    else gl.drawElementsInstanced(gl.TRIANGLE_FAN, this.ring!.count / 2, gl.UNSIGNED_SHORT, 0, n);
  }

  /** The same tiles in another light */
  relight(sun: Sun) {
    const { gl, maps, made, w, h } = this;
    if (!maps || !made || gl.isContextLost()) return;
    const { palette, sunk, up, top, eye } = made;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, maps.height);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, maps.colour);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.grain);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!sunk && !up && !eye) return;
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.words ?? this.grain);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    for (const p of [this.programs.page, this.programs.top, ...(this.programs.side ? [this.programs.side] : [])]) {
      gl.useProgram(p);
      gl.uniform2f(this.at(p, "size"), w, h);
      gl.uniform1f(this.at(p, "flip"), -1);
      gl.uniform2f(this.at(p, "sun"), sun.x, sun.y);
      gl.uniform1i(this.at(p, "heights"), 0);
      gl.uniform1i(this.at(p, "colours"), 1);
      gl.uniform1i(this.at(p, "grain"), 2);
      gl.uniform1f(this.at(p, "drop"), sun.drop);
      gl.uniform1f(this.at(p, "top"), top);
      gl.uniform1f(this.at(p, "scale"), this.scale);
      gl.uniform1f(this.at(p, "glow"), palette.glow);
      gl.uniform1f(this.at(p, "ember"), palette.ember);
      gl.uniform3fv(this.at(p, "ground"), palette.ground);
      gl.uniform1f(this.at(p, "shadeAlpha"), palette.shadeAlpha);
      gl.uniform3fv(this.at(p, "shade"), palette.shade);
      gl.uniform3fv(this.at(p, "tile"), palette.tile);
      gl.uniform3fv(this.at(p, "tall"), palette.tall);
      gl.uniform3fv(this.at(p, "tileShade"), palette.tileShade);
      gl.uniform1i(this.at(p, "words"), 3);
      gl.uniform1f(this.at(p, "inked"), eye && this.words ? 1 : 0);
      gl.uniform1f(this.at(p, "solid"), eye ? 1 : 0);
      if (!eye) continue;
      gl.uniform3fv(this.at(p, "ink"), palette.ink);
      gl.uniform4f(this.at(p, "turn"), Math.cos(eye.turn), Math.sin(eye.turn), Math.cos(eye.pitch), Math.sin(eye.pitch));
      gl.uniform3f(this.at(p, "eye"), eye.x, eye.y, eye.zoom);
      gl.uniform2f(this.at(p, "view"), this.view.w, this.view.h);
    }
    gl.useProgram(this.programs.page);
    gl.bindVertexArray(this.quad);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (eye && this.ring) {
      gl.enable(gl.DEPTH_TEST);
      gl.bindVertexArray(this.ring.foot);
      gl.useProgram(this.programs.side!);
      this.instances(sunk, up, "sides");
      gl.useProgram(this.programs.top);
      this.instances(sunk, up, "top");
    } else {
      gl.useProgram(this.programs.top);
      gl.bindVertexArray(this.tiles);
      this.instances(sunk, up);
    }
    gl.bindVertexArray(null);
  }

  destroy() {
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
    this.canvas.remove();
  }
}
