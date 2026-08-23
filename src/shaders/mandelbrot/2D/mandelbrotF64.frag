precision highp float;

/** iteration, dot_hi, dot_lo, status */
layout(location = 0) out vec4 pc_result;
/** z_hi, iz_hi, dz_hi, diz_hi */
layout(location = 1) out vec4 pc_state1;
/** z_lo, iz_lo, dz_lo, diz_lo */
layout(location = 2) out vec4 pc_state2;

/** ITERATION_ON_FRAME, MAX_ITERATIONS */
uniform vec2 u_const;
/** 1/(zoom*height) hi, 1/(zoom*height) lo, width/2, height/2  */
uniform vec4 u_view;
/** offset_hi, offset_lo */
uniform vec4 u_offset;
uniform float u_zero;
/** iteration, dot_hi, dot_lo, status */
uniform sampler2D u_prev_result;
/** z_hi, iz_hi, dz_hi, diz_hi */
uniform sampler2D u_prev_state1;
/** z_lo, iz_lo, dz_lo, diz_lo */
uniform sampler2D u_prev_state2;

#define NEVER 0.0
#define INF_ESC -2.0
#define PREC_ERR -3.0
#define LIM_FRAME -4.0
#define LIM_MAX -5.0

// Битовый барьер: превращает float в int и обратно через XOR с uniform-нулем.
// Ни один компилятор в мире не сможет оптимизировать плавающую точку через битовые операции.
float break_opt(float val) {
    return intBitsToFloat(floatBitsToInt(val) ^ floatBitsToInt(u_zero));
}

// Побитовый split mantissa (12 бит)
vec2 split(float a) {
    uint u = floatBitsToUint(a);
    uint u_hi = u & 0xFFFFF000u;
    float a_hi = uintBitsToFloat(u_hi);
    float a_lo = a - a_hi;
    return vec2(a_hi, a_lo);
}

// Knuth TwoSum с непробиваемым битовым барьером
vec2 ds_add(vec2 a, vec2 b) {
    float hi = a.x + b.x;
    float v = break_opt(hi) - a.x;
    float a_err = a.x - (break_opt(hi) - v);
    float b_err = b.x - v;
    float lo = a_err + b_err + (a.y + b.y);

    float hi_final = hi + lo;
    float lo_final = lo - (break_opt(hi_final) - hi);
    return vec2(hi_final, lo_final);
}

vec2 ds_sub(vec2 a, vec2 b) {
    return ds_add(a, vec2(-b.x, -b.y));
}

// Dekker TwoProduct для GLSL
vec2 ds_mul(vec2 a, vec2 b) {
    vec2 a_sp = split(a.x);
    vec2 b_sp = split(b.x);

    float p1 = a.x * b.x;
    float p2 = (a_sp.x * b_sp.x - p1) + a_sp.x * b_sp.y + a_sp.y * b_sp.x + a_sp.y * b_sp.y;
    float p3 = p2 + a.x * b.y + a.y * b.x;

    float hi = p1 + p3;
    float lo = p3 - (break_opt(hi) - p1);
    return vec2(hi, lo);
}

// Специализированное точное возведение в квадрат
vec2 ds_sqr(vec2 a) {
    vec2 a_sp = split(a.x);

    float p1 = a.x * a.x;
    float p2 = (a_sp.x * a_sp.x - p1) + 2.0 * a_sp.x * a_sp.y + a_sp.y * a_sp.y;
    float p3 = p2 + 2.0 * a.x * a.y;

    float hi = p1 + p3;
    float lo = p3 - (break_opt(hi) - p1);
    return vec2(hi, lo);
}

void main() {
    ivec2 pixelCoord = ivec2(gl_FragCoord.xy);
    vec4 prevResult = texelFetch(u_prev_result, pixelCoord, 0);

    vec4 prevState1 = texelFetch(u_prev_state1, pixelCoord, 0);
    vec4 prevState2 = texelFetch(u_prev_state2, pixelCoord, 0);

    int prevIterations = int(prevResult.x);
    float status = prevResult.w;

    if(prevIterations > 0) {
        if(status == PREC_ERR || status == INF_ESC) {
            pc_result = prevResult;
            pc_state1 = prevState1;
            pc_state2 = prevState2;
            return;
        }
    }

    vec2 z_x = prevIterations <= 0 ? vec2(0.0) : vec2(prevState1.x, prevState2.x);
    vec2 z_y = prevIterations <= 0 ? vec2(0.0) : vec2(prevState1.y, prevState2.y);
    vec2 dz_x = prevIterations <= 0 ? vec2(0.0) : vec2(prevState1.z, prevState2.z);
    vec2 dz_y = prevIterations <= 0 ? vec2(0.0) : vec2(prevState1.w, prevState2.w);

    vec2 coord = gl_FragCoord.xy - u_view.zw;

    vec2 screenCoord_x = ds_mul(vec2(coord.x, 0.0), u_view.xy);
    vec2 screenCoord_y = ds_mul(vec2(coord.y, 0.0), u_view.xy);

    vec2 c_x = ds_add(screenCoord_x, vec2(u_offset.x, u_offset.z));
    vec2 c_y = ds_add(screenCoord_y, vec2(u_offset.y, u_offset.w));

    vec2 checkZ_x = z_x;
    vec2 checkZ_y = z_y;
    int power = 1;
    int count = 0;

    int iterationOnFrame = int(u_const.x);
    for(int i = 0; i < iterationOnFrame; i++) {
        vec2 z2x = ds_sqr(z_x);
        vec2 z2y = ds_sqr(z_y);

        vec2 dotZ = ds_add(z2x, z2y);
        if(dotZ.x > 4.0) {
            pc_result = vec4(float(prevIterations + i), dotZ, INF_ESC);
            pc_state1 = vec4(z_x.x, z_y.x, dz_x.x, dz_y.x);
            pc_state2 = vec4(z_x.y, z_y.y, dz_x.y, dz_y.y);
            return;
        }

        vec2 zxy = ds_mul(z_x, z_y);
        vec2 zxy2 = vec2(zxy.x * 2.0, zxy.y * 2.0);

        z_x = ds_add(ds_sub(z2x, z2y), c_x);
        z_y = ds_add(zxy2, c_y);

        if(z_x == checkZ_x && z_y == checkZ_y) {
            pc_result = vec4(float(prevIterations + i), dotZ, PREC_ERR);
            pc_state1 = vec4(z_x.x, z_y.x, dz_x.x, dz_y.x);
            pc_state2 = vec4(z_x.y, z_y.y, dz_x.y, dz_y.y);
            return;
        }

        count++;
        if(count >= power) {
            checkZ_x = z_x;
            checkZ_y = z_y;
            power <<= 1;
            count = 0;
        }
    }

    float currentIteration = float(prevIterations + iterationOnFrame);
    bool outOfMaxIterations = currentIteration >= u_const.y;
    vec2 dotZ = ds_add(ds_sqr(z_x), ds_sqr(z_y));

    pc_result = vec4(currentIteration, dotZ, outOfMaxIterations ? LIM_MAX : LIM_FRAME);
    pc_state1 = vec4(z_x.x, z_y.x, dz_x.x, dz_y.x);
    pc_state2 = vec4(z_x.y, z_y.y, dz_x.y, dz_y.y);
}