import Big from 'big.js';

Big.DP = 60;
Big.RM = 1;

interface BigPoint {
  x: Big;
  y: Big;
}

const ZERO_POINT: BigPoint = {
  x: new Big(0),
  y: new Big(0),
};

export function bigIntPoint(offsetX: number, offsetY: number) {
  const start = performance.now();

  const C: BigPoint = {
    x: new Big(offsetX),
    y: new Big(offsetY),
  };

  const iterations = [] as { pointX: string; pointY: string; timeFromStart: number }[];

  let Z = ZERO_POINT;

  for (let index = 0; index < 100; index++) {
    const secondIteration = stepMandelbrot(Z, C);
    if (!secondIteration) break;
    Z = secondIteration;
    iterations.push({
      pointX: Z.x.toFixed(20),
      pointY: Z.y.toFixed(20),
      timeFromStart: performance.now() - start,
    });
  }

  return iterations;
}

const TWO = new Big(2);
const PRECISION_DP = 60;
/**
 * Вычисляет 1 итерацию Мандельброта с фиксированной точностью
 */
function stepMandelbrot(Z: BigPoint, C: BigPoint) {
  // 1. Считаем квадраты компонентов и обрезаем хвосты
  const zx2 = Z.x.pow(2);
  const zy2 = Z.y.pow(2);

  // 2. Проверка условия побега (dotZ > 4)
  if (zx2.plus(zy2).gt(4)) return undefined;

  // 3. 2 * Z_x * Z_y с обрезкой
  const twoZxZy = TWO.mul(Z.x).mul(Z.y);

  return {
    // Next Z_x = Z_x^2 - Z_y^2 + C_x
    x: zx2.minus(zy2).plus(C.x).round(PRECISION_DP),
    // Next Z_y = 2 * Z_x * Z_y + C_y
    y: twoZxZy.plus(C.y).round(PRECISION_DP),
  } satisfies BigPoint;
}
