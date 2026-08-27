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
import { bigIntPoint } from './bigIntPoint';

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
      state1: currentTextures[1],
      state2: currentTextures[2],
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
    return this.currentZoom > 15000; // подобрано вручную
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
    if (!this.timeoutBigInt) {
      const [offsetX, offsetY] = this.currentOffset;
      this.timeoutBigInt = setTimeout(() => {
        const iterations = bigIntPoint(offsetX, offsetY);
        console.log('BigInt one point', iterations);
        // this.timeoutBigInt = undefined;
      });
    }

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

      if (this.isFullCompute()) {
        const initX = Math.round(this.currentWidth / 2 - 3);
        const initY = Math.round(this.currentHeight / 2 - 3);

        const length = 7;
        const pixelsData = Array.from({ length }, (_, y) =>
          Array.from({ length }, (_, x) => this.debugPixel(initX + x, initY + y))
        );
        console.log(`--- Real Data ---`, pixelsData);
      }

      this.screen(...props);
      this.invalidate();
      return;
    }

    if (this.screenPass.getNeedAdditionalRender()) {
      this.screen(...props);
    }
  }
  private timeoutBigInt?: ReturnType<typeof setTimeout>;
  private shift(...props: Parameters<RenderCallback>) {
    const { gl } = props[0];
    let textures = this.targets.currentTextures;
    gl.setRenderTarget(this.targets.writeTarget);

    this.shiftPass.render({
      gl,
      result: textures[0],
      state1: textures[1],
      state2: textures[2],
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

    if (this.isF64Zoom()) {
      this.computePass64.render({
        gl,
        result: textures[0],
        state1: textures[1],
        state2: textures[2],
        scissors,
      });
    } else {
      this.computePass.render({
        gl,
        result: textures[0],
        state: textures[1],
        scissors,
      });
    }

    this.targets.swap();
    textures = this.targets.currentTextures;
    gl.setRenderTarget(this.targets.writeTarget);

    if (this.isF64Zoom()) {
      this.computePass64.render({
        gl,
        result: textures[0],
        state1: textures[1],
        state2: textures[2],
        scissors,
      });
    } else {
      this.computePass.render({
        gl,
        result: textures[0],
        state: textures[1],
        scissors,
      });
    }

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
    // 1. Математика перевода экранных координат в мировые
    const width = this.currentWidth;
    const height = this.currentHeight;
    const zoom = this.currentZoom;
    const offset = this.currentOffset;

    // gl_FragCoord.xy берет центр пикселя (+0.5). Вычитаем u_view.zw (width/2)
    const coordX = x + 0.5 - width / 2;
    const coordY = y + 0.5 - height / 2;

    // Масштабирование на u_view.xy
    const scale = 1 / (zoom * height);

    // Прибавление u_offset
    const sceneX = offset[0] + coordX * scale;
    const sceneY = offset[1] + coordY * scale;

    // 2. Чтение данных из GPU
    const result = new Float32Array(4); // pc_result (location 0)
    const state1 = new Float32Array(4); // pc_state1 (location 1 - HI)
    const state2 = new Float32Array(4); // pc_state2 (location 2 - LO)

    const gl = this.gl.getContext() as WebGL2RenderingContext;
    const target = this.targets.readTarget;
    this.gl.setRenderTarget(target);

    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.FLOAT, result);

    gl.readBuffer(gl.COLOR_ATTACHMENT1);
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.FLOAT, state1);

    gl.readBuffer(gl.COLOR_ATTACHMENT2);
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.FLOAT, state2);

    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    this.gl.setRenderTarget(null);

    // 3. Формирование лога
    const data = {
      iterations: result[0],
      status: result[3],
      pixel: { x, y },
      scene_coords: { x: sceneX, y: sceneY },
      dotZ: { hi: result[1], lo: result[2] },
      z_x: { hi: state1[0], lo: state2[0] },
      z_y: { hi: state1[1], lo: state2[1] },
    };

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
