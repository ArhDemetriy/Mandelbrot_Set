import type { RenderCallback } from '@react-three/fiber';
import {
  type DataTexture,
  FloatType,
  NearestFilter,
  type RenderTargetOptions,
  type ShaderMaterial,
  type Vector3,
  type WebGLRenderer,
} from 'three';

import { GPUResourceManager } from './GPUResourceManager';
import { ComputePass } from './passes/ComputePass';
import { QuadRenderer } from './passes/QuadRenderer';
import { ScreenPass } from './passes/ScreenPass';
import { ShiftPass } from './passes/ShiftPass';
import { getShiftDirtyRects } from './utils';
import { ComputePass64 } from './passes/ComputePass64';

export class MandelbrotEngine {
  private readonly quadRenderer = new QuadRenderer<ShaderMaterial>();
  private readonly shiftPass: ShiftPass<DataTexture>;
  private readonly computePass: ComputePass;
  private readonly computePass64: ComputePass64;

  private readonly screenPass: ScreenPass<DataTexture>;
  private readonly targets: GPUResourceManager;
  constructor({
    gl,
    invalidate,

    width,
    height,
    zoom,
    offset,

    paletteA,
    paletteB,
    paletteC,
    paletteD,
  }: {
    gl: WebGLRenderer;
    invalidate: (frames?: number | undefined) => void;
    width: number;
    height: number;
    zoom: number;
    offset: [number, number];

    paletteA: Vector3;
    paletteB: Vector3;
    paletteC: Vector3;
    paletteD: Vector3;
  }) {
    this.currentHeight = height;
    this.currentWidth = width;
    this.currentZoom = zoom;
    this.currentOffset = offset;
    this.gl = gl;
    this.invalidate = invalidate;

    this.targets = new GPUResourceManager({ width, height, ...MandelbrotEngine.getRenderTargetOptions() });
    this.targets.clear(gl, null);
    const { currentTextures } = this.targets;

    const render = this.quadRenderer.render.bind(this.quadRenderer);
    this.shiftPass = new ShiftPass({
      render,
      result: currentTextures[0],
      state: currentTextures[1],
      width,
      height,
    });

    this.computePass = new ComputePass({
      render,
      result: currentTextures[0],
      state: currentTextures[1],
      width,
      height,
      iterationsPerFrame: MandelbrotEngine.iterationsPerFrame,
      maxIterations: MandelbrotEngine.maxIterations,
      zoom,
      offset,
    });

    this.computePass64 = new ComputePass64({
      render,
      result: currentTextures[0],
      state1: currentTextures[1],
      state2: currentTextures[2],
      width,
      height,
      iterationsPerFrame: MandelbrotEngine.iterationsPerFrame,
      maxIterations: MandelbrotEngine.maxIterations,
      zoom,
      offset,
    });

    this.screenPass = new ScreenPass({
      render,
      result: currentTextures[0],
      width,
      height,
      zoom,
      paletteA,
      paletteB,
      paletteC,
      paletteD,
    });

    this.thisFreeStep = this.step.bind(this);

    this.invalidate();
  }
  private invalidate: (frames?: number | undefined) => void;
  public setInvalidate(invalidate: (frames?: number | undefined) => void) {
    this.invalidate = invalidate;
  }

  public setSize(width: number, height: number) {
    this.currentHeight = height;
    this.currentWidth = width;

    this.targets.resize(width, height);
    this.computePass.setScale({ zoom: this.currentZoom, width, height });
    this.computePass64.setScale({ zoom: this.currentZoom, width, height });
    this.shiftPass.resetShift();
    this.shiftPass.setSize(width, height);
    this.screenPass.setSize({ width, height });

    this.targets.clear(this.gl, null);
    this.resetCompute();
    this.invalidate();
  }

  public setZoom(zoom: number) {
    this.currentZoom = zoom;

    this.computePass.setScale({ zoom, width: this.currentWidth, height: this.currentHeight });
    this.computePass64.setScale({ zoom, width: this.currentWidth, height: this.currentHeight });
    this.screenPass.setZoom({ zoom });

    this.resetCompute();
    this.invalidate();
  }
  private currentHeight: number;
  private currentWidth: number;
  private currentZoom: number;
  private isF64Zoom() {
    return this.currentZoom > 35000;
  }

  public setOffset(offset: [number, number]) {
    const { 0: prevOffsetX, 1: prevOffsetY } = this.currentOffset;
    const { 0: currentOffsetX, 1: currentOffsetY } = (this.currentOffset = offset);

    this.computePass.setOffset(offset);
    this.computePass64.setOffset(offset);

    const scale = this.currentHeight * this.currentZoom;
    this.shiftPass.incShift({
      X: (currentOffsetX - prevOffsetX) * scale,
      Y: (currentOffsetY - prevOffsetY) * scale,
    });

    this.screenPass.resetZoom();
    this.resetCompute();
    this.invalidate();
  }
  private currentOffset: [number, number];

  // управление рендером
  public readonly thisFreeStep: MandelbrotEngine['step'];

  public step(...props: Parameters<RenderCallback>) {
    if (this.shiftPass.existShift()) {
      this.shift(...props);
      this.screen(...props);
      this.invalidate();
      return;
    }

    if (this.screenPass.afterZoomStage()) {
      if (this.screenPass.existZoomScale()) {
        const { gl } = props[0];
        this.screenPass.stopZoom();
        this.targets.clear(gl, null);
      }
      this.compute(...props);
      this.screen(...props);
      this.invalidate();
      return;
    }

    if (this.screenPass.existZoomScale()) {
      this.zoom(...props);
      this.invalidate();
      return;
    }

    if (!this.isFullCompute()) {
      this.compute(...props);
      this.screen(...props);
      this.invalidate();
      return;
    }

    if (this.screenPass.getNeedAdditionalRender()) {
      this.screen(...props);
    }
  }

  private shift(...props: Parameters<RenderCallback>) {
    const { gl } = props[0];
    let textures = this.targets.currentTextures;
    gl.setRenderTarget(this.targets.writeTarget);

    this.shiftPass.render({
      gl,
      result: textures[0],
      state: textures[1],
    });

    const completeShift = this.shiftPass.resetShift();
    const { width, height } = this.targets.writeTarget;
    const scissors = getShiftDirtyRects({
      dx: completeShift.X,
      dy: completeShift.Y,
      width,
      height,
    });

    this.targets.swap();
    textures = this.targets.currentTextures;
    gl.setRenderTarget(this.targets.writeTarget);

    this.computePass.render({
      gl,
      result: textures[0],
      state: textures[1],
      scissors,
    });

    this.targets.swap();
    textures = this.targets.currentTextures;
    gl.setRenderTarget(this.targets.writeTarget);

    this.computePass.render({
      gl,
      result: textures[0],
      state: textures[1],
      scissors,
    });

    this.targets.swap();
    this.gl.setRenderTarget(null);
  }
  private zoom(...props: Parameters<RenderCallback>) {
    const { gl } = props[0];
    gl.setRenderTarget(null);
    this.screenPass.zoomRender({ gl, computeResultTexture: this.targets.currentTextures[0] });
  }
  private compute(...props: Parameters<RenderCallback>) {
    const { gl } = props[0];
    const { currentTextures, writeTarget } = this.targets;

    gl.setRenderTarget(writeTarget);

    if (this.isF64Zoom()) {
      this.computePass64.render({
        gl,
        result: currentTextures[0],
        state1: currentTextures[1],
        state2: currentTextures[2],
      });
    } else {
      this.computePass.render({
        gl,
        result: currentTextures[0],
        state: currentTextures[1],
      });
    }

    gl.setRenderTarget(null);

    this.targets.swap();
    this.incCompute();
  }
  private screen(...props: Parameters<RenderCallback>) {
    const { gl } = props[0];
    gl.setRenderTarget(null);
    this.screenPass.render({ gl, computeResultTexture: this.targets.currentTextures[0] });
  }

  private iterations = 0;
  private isFullCompute() {
    return this.iterations >= MandelbrotEngine.maxIterations;
  }
  private resetCompute() {
    this.iterations = 0;
  }
  private incCompute() {
    this.iterations += MandelbrotEngine.iterationsPerFrame;
  }

  private static iterationsPerFrame = 20;
  private static maxIterations = 10000;

  public setPalette(palettes: Parameters<ScreenPass['setPalette']>[0]) {
    this.screenPass.setPalette(palettes);
    this.invalidate();
  }

  public dispose() {
    this.screenPass.dispose();
    this.computePass.dispose();
    this.computePass64.dispose();
    this.shiftPass.dispose();
    this.quadRenderer.dispose();
    this.targets.dispose();
  }

  public setGl(gl: WebGLRenderer) {
    this.gl = gl;
  }
  private gl: WebGLRenderer;

  public forceReset() {
    this.targets.clear(this.gl);
  }

  public debugPixel(x: number, y: number) {
    const gl = this.gl.getContext() as WebGL2RenderingContext;
    const target = this.targets.readTarget;

    const result = new Float32Array(4); // pc_result (location 0)
    const state1 = new Float32Array(4); // pc_state1 (location 1 - HI)
    const state2 = new Float32Array(4); // pc_state2 (location 2 - LO)

    // Привязываем Target через Three.js (bindFramebuffer)
    this.gl.setRenderTarget(target);

    // Считываем напрямую через WebGL2 API без сброса buffers от Three.js
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.FLOAT, result);

    gl.readBuffer(gl.COLOR_ATTACHMENT1);
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.FLOAT, state1);

    gl.readBuffer(gl.COLOR_ATTACHMENT2);
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.FLOAT, state2);

    // Восстанавливаем дефолтное состояние
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    this.gl.setRenderTarget(null);

    const data = {
      iterations: result[0],
      dotZ_hi: result[1],
      status: result[2],
      z_x: { hi: state1[0], lo: state2[0] },
      z_y: { hi: state1[1], lo: state2[1] },
      dz_x: { hi: state1[2], lo: state2[2] },
      dz_y: { hi: state1[3], lo: state2[3] },
    };

    console.log(`--- Pixel [${x}, ${y}] Real Data ---`, data);
    return data;
  }

  private static getRenderTargetOptions() {
    return {
      count: 3,
      minFilter: NearestFilter,
      magFilter: NearestFilter,
      type: FloatType,
    } satisfies RenderTargetOptions;
  }
}
