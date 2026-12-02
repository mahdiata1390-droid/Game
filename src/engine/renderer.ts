// Batched WebGL2 renderer: every visible box in the scene is drawn with one
// instanced draw call. Per-instance data carries transform, albedo, atlas tile,
// UV tiling, emissive amount and a selection flag.

import { compose, lookAt, multiply, mat4, orthographic, perspective, normalize, type Vec3 } from "./math";
import { ATLAS_CELL, ATLAS_PAD_PX, ATLAS_TILES_PER_ROW } from "./textures";

const INSTANCE_FLOATS = 24;
const INSTANCE_BYTES = INSTANCE_FLOATS * 4;
const ATLAS_TILES = ATLAS_TILES_PER_ROW;
/** guard band, expressed in cell-local UV units */
const ATLAS_PAD_UV = (ATLAS_PAD_PX / ATLAS_CELL).toFixed(6);
const ATLAS_INSET_UV = (1 - (ATLAS_PAD_PX * 2) / ATLAS_CELL).toFixed(6);

const VERT = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec2 aUV;
layout(location=3) in mat4 aModel;
layout(location=7) in vec4 aColorTile;
layout(location=8) in vec4 aParams;

uniform mat4 uViewProj;

out vec2 vUV;
out vec3 vNormal;
out vec3 vWorld;
out vec3 vColor;
out vec2 vRepeat;
out float vTile;
out float vEmissive;
out float vSelected;

void main() {
  vec4 world = aModel * vec4(aPos, 1.0);
  vWorld = world.xyz;
  vUV = aUV;
  vNormal = mat3(aModel) * aNormal;
  vColor = aColorTile.rgb;
  vTile = aColorTile.w;
  vRepeat = aParams.xy;
  vEmissive = aParams.z;
  vSelected = aParams.w;
  gl_Position = uViewProj * world;
}`;

const FRAG = `#version 300 es
precision highp float;

uniform sampler2D uAtlas;
uniform sampler2D uShadow;
uniform mat4 uLightViewProj;
uniform vec2 uResolution;
uniform float uShadowTexel;
uniform vec3 uLightDir;
uniform vec3 uLightColor;
uniform vec3 uAmbient;
uniform vec3 uFogColor;
uniform float uFogNear;
uniform float uFogFar;
uniform vec3 uCamPos;

in vec2 vUV;
in vec3 vNormal;
in vec3 vWorld;
in vec3 vColor;
in vec2 vRepeat;
in float vTile;
in float vEmissive;
in float vSelected;

out vec4 fragColor;

void main() {
  vec3 n = normalize(vNormal);
  vec3 albedo = vColor;
  if (vTile >= 0.0) {
    vec2 cell = vec2(mod(vTile, ${ATLAS_TILES}.0), floor(vTile / ${ATLAS_TILES}.0));
    // Sample inside the cell's guard band so mip filtering never crosses tiles.
    vec2 local = ${ATLAS_PAD_UV} + fract(vUV * vRepeat) * ${ATLAS_INSET_UV};
    vec2 uv = (cell + local) / ${ATLAS_TILES}.0;
    albedo *= texture(uAtlas, uv).rgb;
  }

  // Relief lighting: the albedo's luminance gradient tilts the surface normal,
  // so masonry, planks, fur and cloth catch the light instead of reading flat.
  vec3 relief = n;
  if (vTile >= 0.0) {
    float h = dot(albedo, vec3(0.299, 0.587, 0.114));
    vec3 dpx = dFdx(vWorld);
    vec3 dpy = dFdy(vWorld);
    vec3 bump = n - (dFdx(h) * normalize(dpx) + dFdy(h) * normalize(dpy)) * 3.2;
    relief = normalize(mix(n, normalize(bump), 0.8));
  }

  // Cascaded-free directional shadow map, 3x3 PCF.
  vec4 lp = uLightViewProj * vec4(vWorld + relief * 0.06, 1.0);
  vec3 sc = lp.xyz / max(lp.w, 0.0001);
  sc = sc * 0.5 + 0.5;
  float shadow = 1.0;
  if (sc.x > 0.002 && sc.x < 0.998 && sc.y > 0.002 && sc.y < 0.998 && sc.z < 0.999) {
    float bias = max(0.0024 * (1.0 - dot(relief, uLightDir)), 0.0006);
    float sum = 0.0;
    for (int x = -1; x <= 1; x++) {
      for (int y = -1; y <= 1; y++) {
        float d = texture(uShadow, sc.xy + vec2(float(x), float(y)) * uShadowTexel).r;
        sum += sc.z - bias > d ? 0.0 : 1.0;
      }
    }
    shadow = sum / 9.0;
  }

  float ndl = max(dot(relief, uLightDir), 0.0);
  float hemi = 0.52 + 0.48 * relief.y;
  vec3 lit = albedo * (uAmbient * hemi + uLightColor * ndl * shadow);

  // Metal and glass pick up a highlight; cloth and earth stay matte.
  vec3 viewDir = normalize(uCamPos - vWorld);
  vec3 halfDir = normalize(viewDir + uLightDir);
  float gloss = 0.04;
  if (vTile > 18.5 && vTile < 22.5) gloss = 0.5;   // steel, iron, bronze, chain
  if (vTile > 9.5 && vTile < 10.5) gloss = 0.7;    // chased gold
  if (vTile > 8.5 && vTile < 9.5) gloss = 0.28;    // marble
  float spec = pow(max(dot(relief, halfDir), 0.0), 52.0) * gloss * shadow;
  lit += uLightColor * spec;

  lit = mix(lit, albedo * 1.35, vEmissive);
  float dist = length(vWorld - uCamPos);
  float fog = smoothstep(uFogNear, uFogFar, dist);
  vec3 color = mix(lit, uFogColor, fog);
  if (vSelected > 0.5) color = mix(color, vec3(1.0, 0.83, 0.35), 0.5);

  // Filmic tone map plus a soft vignette: deeper darks, clean highlights.
  color = (color * (2.51 * color + 0.03)) / (color * (2.43 * color + 0.59) + 0.14);
  vec2 q = gl_FragCoord.xy / uResolution;
  float vig = smoothstep(1.08, 0.22, length(q - 0.5));
  color *= mix(0.76, 1.05, vig);
  fragColor = vec4(color, 1.0);
}`;

const SKY_VERT = `#version 300 es
out vec2 vUV;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUV = p;
  gl_Position = vec4(p * 2.0 - 1.0, 1.0, 1.0);
}`;

const SKY_FRAG = `#version 300 es
precision highp float;
uniform vec3 uFogColor;
uniform vec3 uZenith;
uniform vec3 uSunColor;
in vec2 vUV;
out vec4 fragColor;
void main() {
  float up = clamp(vUV.y, 0.0, 1.0);
  vec3 sky = mix(uFogColor, uZenith, pow(up, 0.5));
  // a broad warm haze where the sun sits, and a cool lift at the horizon
  float glow = pow(max(0.0, 1.0 - abs(up - 0.66) * 1.7), 5.0);
  sky += uSunColor * glow * 0.12;
  sky += vec3(0.02, 0.03, 0.05) * (1.0 - up);
  float dither = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) / 255.0;
  fragColor = vec4(sky + dither, 1.0);
}`;

const DEPTH_FRAG = `#version 300 es
precision mediump float;
void main() {}`;

export type Camera = {
  eye: Vec3;
  target: Vec3;
  fov: number;
  near: number;
  far: number;
};

export type Light = {
  /** Direction the light comes from (normalised). */
  dir: Vec3;
  color: [number, number, number];
  ambient: [number, number, number];
  fogColor: [number, number, number];
  fogNear: number;
  fogFar: number;
};

export type Instance = {
  x: number; y: number; z: number;
  sx?: number; sy?: number; sz?: number;
  yaw?: number; pitch?: number;
  color: [number, number, number];
  tile?: number;
  repeat?: number;
  /** vertical tiling, for long thin surfaces such as roads and curtain walls */
  repeatY?: number;
  emissive?: number;
  selected?: boolean;
};

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(`shader compile failed: ${gl.getShaderInfoLog(shader)}`);
  }
  return shader;
}

function cubeGeometry(): { verts: Float32Array; indices: Uint16Array } {
  // 6 faces x 4 corners, positions/normals/uvs.
  const faces: Array<{ n: [number, number, number]; corners: Array<[number, number, number]> }> = [
    { n: [0, 0, 1], corners: [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]] },
    { n: [0, 0, -1], corners: [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]] },
    { n: [1, 0, 0], corners: [[1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1]] },
    { n: [-1, 0, 0], corners: [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]] },
    { n: [0, 1, 0], corners: [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]] },
    { n: [0, -1, 0], corners: [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]] },
  ];
  const verts: number[] = [];
  const indices: number[] = [];
  const uvs: Array<[number, number]> = [[0, 0], [1, 0], [1, 1], [0, 1]];
  faces.forEach((face, f) => {
    face.corners.forEach((corner, i) => {
      verts.push(corner[0] * 0.5, corner[1] * 0.5, corner[2] * 0.5, ...face.n, ...uvs[i]);
    });
    const base = f * 4;
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  });
  return { verts: new Float32Array(verts), indices: new Uint16Array(indices) };
}

export class Renderer {
  readonly gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private shadowProgram: WebGLProgram;
  private skyProgram: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private vbo: WebGLBuffer;
  private ebo: WebGLBuffer;
  private instanceBuffer: WebGLBuffer;
  private shadowFbo: WebGLFramebuffer;
  private shadowTexture: WebGLTexture;
  private shadowUniforms: Record<string, WebGLUniformLocation | null> = {};
  private skyUniforms: Record<string, WebGLUniformLocation | null> = {};
  private shadowSize = 2048;
  private data = new Float32Array(INSTANCE_FLOATS * 4096);
  private count = 0;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};
  private viewProj = mat4();
  private proj = mat4();
  private view = mat4();
  private lightViewProj = mat4();
  private lightProj = mat4();
  private lightView = mat4();
  private zenith: [number, number, number] = [0.2, 0.36, 0.62];
  private skyFog: [number, number, number] = [0.4, 0.5, 0.6];
  private skySun: [number, number, number] = [1, 1, 1];
  private canvas: HTMLCanvasElement;

  stats = { instances: 0, drawCalls: 0, gpuInstancesKiB: 0 };

  constructor(canvas: HTMLCanvasElement, atlas: WebGLTexture) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", { antialias: true, alpha: false });
    if (!gl) throw new Error("WebGL2 is not available in this browser");
    this.gl = gl;

    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(`program link failed: ${gl.getProgramInfoLog(prog)}`);
    }
    this.program = prog;

    for (const name of [
      "uViewProj", "uAtlas", "uShadow", "uLightViewProj", "uResolution", "uShadowTexel",
      "uLightDir", "uLightColor", "uAmbient", "uFogColor", "uFogNear", "uFogFar", "uCamPos",
    ]) {
      this.uniforms[name] = gl.getUniformLocation(prog, name);
    }

    // Depth-only pass for the sun's shadow map, sharing the instanced VAO.
    const shadowProg = gl.createProgram()!;
    gl.attachShader(shadowProg, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(shadowProg, compile(gl, gl.FRAGMENT_SHADER, DEPTH_FRAG));
    gl.linkProgram(shadowProg);
    if (!gl.getProgramParameter(shadowProg, gl.LINK_STATUS)) {
      throw new Error(`shadow program link failed: ${gl.getProgramInfoLog(shadowProg)}`);
    }
    this.shadowProgram = shadowProg;
    this.shadowUniforms.uViewProj = gl.getUniformLocation(shadowProg, "uViewProj");

    // Fullscreen sky gradient, drawn before the world.
    const skyProg = gl.createProgram()!;
    gl.attachShader(skyProg, compile(gl, gl.VERTEX_SHADER, SKY_VERT));
    gl.attachShader(skyProg, compile(gl, gl.FRAGMENT_SHADER, SKY_FRAG));
    gl.linkProgram(skyProg);
    if (!gl.getProgramParameter(skyProg, gl.LINK_STATUS)) {
      throw new Error(`sky program link failed: ${gl.getProgramInfoLog(skyProg)}`);
    }
    this.skyProgram = skyProg;
    for (const name of ["uFogColor", "uZenith", "uSunColor"]) {
      this.skyUniforms[name] = gl.getUniformLocation(skyProg, name);
    }

    const { verts, indices } = cubeGeometry();
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);

    this.vbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);

    const stride = 32;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride, 24);

    this.ebo = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ebo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

    this.instanceBuffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
    for (let i = 0; i < 4; i++) {
      const loc = 3 + i;
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, INSTANCE_BYTES, i * 16);
      gl.vertexAttribDivisor(loc, 1);
    }
    // albedo + atlas tile
    gl.enableVertexAttribArray(7);
    gl.vertexAttribPointer(7, 4, gl.FLOAT, false, INSTANCE_BYTES, 64);
    gl.vertexAttribDivisor(7, 1);
    // uv repeat, emissive, selected
    gl.enableVertexAttribArray(8);
    gl.vertexAttribPointer(8, 4, gl.FLOAT, false, INSTANCE_BYTES, 80);
    gl.vertexAttribDivisor(8, 1);

    gl.bindVertexArray(null);

    // Shadow map: one depth texture, sampled with a manual PCF compare.
    this.shadowTexture = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, this.shadowSize, this.shadowSize, 0,
      gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.shadowFbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadowTexture, 0);
    gl.drawBuffers([gl.NONE]);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`shadow framebuffer incomplete: ${status}`);
    }

    gl.useProgram(prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, atlas);
    gl.uniform1i(this.uniforms.uAtlas!, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTexture);
    gl.uniform1i(this.uniforms.uShadow!, 1);
    gl.activeTexture(gl.TEXTURE0);

    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);

    this.resize();
  }

  resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const height = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.gl.viewport(0, 0, width, height);
    this.gl.useProgram(this.program);
    this.gl.uniform2f(this.uniforms.uResolution!, width, height);
    this.gl.uniform1f(this.uniforms.uShadowTexel!, 1 / this.shadowSize);
  }

  begin(camera: Camera, light: Light): void {
    this.count = 0;
    const aspect = this.canvas.width / Math.max(1, this.canvas.height);
    perspective(this.proj, camera.fov, aspect, camera.near, camera.far);
    lookAt(this.view, camera.eye, camera.target, { x: 0, y: 1, z: 0 });
    multiply(this.viewProj, this.proj, this.view);

    // The sun's shadow camera follows the point the player is looking at, so
    // the 160-unit shadow box is always where the player is standing.
    const dir = normalize(light.dir);
    const center = camera.target;
    const eye = {
      x: center.x + dir.x * 170,
      y: center.y + dir.y * 170,
      z: center.z + dir.z * 170,
    };
    const up = Math.abs(dir.y) > 0.97 ? { x: 0, y: 0, z: 1 } : { x: 0, y: 1, z: 0 };
    lookAt(this.lightView, eye, center, up);
    orthographic(this.lightProj, -82, 82, -82, 82, 8, 380);
    multiply(this.lightViewProj, this.lightProj, this.lightView);

    const day = Math.max(0.06, Math.min(1, light.dir.y));
    this.zenith = [
      light.fogColor[0] * 0.34 + 0.03 + day * 0.04,
      light.fogColor[1] * 0.5 + 0.06 + day * 0.06,
      light.fogColor[2] * 0.78 + 0.14 + day * 0.12,
    ];
    this.skyFog = [...light.fogColor];
    this.skySun = [...light.color];

    const gl = this.gl;
    gl.clearColor(light.fogColor[0], light.fogColor[1], light.fogColor[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.program);
    gl.uniformMatrix4fv(this.uniforms.uViewProj!, false, this.viewProj);
    gl.uniform3f(this.uniforms.uLightDir!, light.dir.x, light.dir.y, light.dir.z);
    gl.uniform3f(this.uniforms.uLightColor!, ...light.color);
    gl.uniform3f(this.uniforms.uAmbient!, ...light.ambient);
    gl.uniform3f(this.uniforms.uFogColor!, ...light.fogColor);
    gl.uniform1f(this.uniforms.uFogNear!, light.fogNear);
    gl.uniform1f(this.uniforms.uFogFar!, light.fogFar);
    gl.uniform3f(this.uniforms.uCamPos!, camera.eye.x, camera.eye.y, camera.eye.z);
    gl.uniformMatrix4fv(this.uniforms.uLightViewProj!, false, this.lightViewProj);
  }

  push(i: Instance): void {
    if ((this.count + 1) * INSTANCE_FLOATS > this.data.length) {
      const grown = new Float32Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
    }
    const base = this.count * INSTANCE_FLOATS;
    compose(
      this.data, base,
      i.x, i.y, i.z,
      i.yaw ?? 0, i.pitch ?? 0,
      i.sx ?? 1, i.sy ?? 1, i.sz ?? 1,
    );
    this.data[base + 16] = i.color[0];
    this.data[base + 17] = i.color[1];
    this.data[base + 18] = i.color[2];
    this.data[base + 19] = i.tile ?? 0;
    const repeat = i.repeat ?? 1;
    this.data[base + 20] = repeat;
    this.data[base + 21] = i.repeatY ?? repeat;
    this.data[base + 22] = i.emissive ?? 0;
    this.data[base + 23] = i.selected ? 1 : 0;
    this.count++;
  }

  flush(): void {
    this.stats.instances = this.count;
    this.stats.gpuInstancesKiB = Math.round((this.count * INSTANCE_BYTES) / 1024);
    const gl = this.gl;
    const width = this.canvas.width;
    const height = this.canvas.height;

    // 1. Shadow pass: depth only, from the sun.
    if (this.count > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, this.data.subarray(0, this.count * INSTANCE_FLOATS), gl.DYNAMIC_DRAW);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
      gl.viewport(0, 0, this.shadowSize, this.shadowSize);
      gl.colorMask(false, false, false, false);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.useProgram(this.shadowProgram);
      gl.uniformMatrix4fv(this.shadowUniforms.uViewProj!, false, this.lightViewProj);
      gl.bindVertexArray(this.vao);
      gl.drawElementsInstanced(gl.TRIANGLES, 36, gl.UNSIGNED_SHORT, 0, this.count);
      gl.bindVertexArray(null);
      gl.colorMask(true, true, true, true);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, width, height);
    }

    // 2. Sky: a fullscreen gradient, no depth writes, behind everything.
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    gl.useProgram(this.skyProgram);
    gl.uniform3f(this.skyUniforms.uFogColor!, ...this.skyFog);
    gl.uniform3f(this.skyUniforms.uZenith!, ...this.zenith);
    gl.uniform3f(this.skyUniforms.uSunColor!, ...this.skySun);
    gl.bindVertexArray(null);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.enable(gl.CULL_FACE);

    // 3. World: one instanced draw with the shadow map applied.
    if (this.count > 0) {
      gl.useProgram(this.program);
      gl.bindVertexArray(this.vao);
      gl.drawElementsInstanced(gl.TRIANGLES, 36, gl.UNSIGNED_SHORT, 0, this.count);
      gl.bindVertexArray(null);
    }

    this.stats.drawCalls = this.count > 0 ? 3 : 1;
  }
}
