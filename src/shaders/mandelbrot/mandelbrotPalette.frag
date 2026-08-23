precision highp float;

out vec4 pc_color;

uniform float u_zero;
/** TWO_PI, 1 / (log2 * 2), 1 / log2 */
uniform vec3 u_const;

/** iteration, dot_hi, dot_lo, status */
uniform sampler2D u_compute_result;

/** width/2, height/2, 1 / (width * zoom_scale), 1 / (height * zoom_scale) */
uniform vec4 u_resolution;
uniform int u_pass_type;

uniform vec3 u_palette_a;
uniform vec3 u_palette_b;
uniform vec3 u_palette_c;
uniform vec3 u_palette_d;

// status
#define NEVER 0.0
#define INF_ESC -2.0
#define PREC_ERR -3.0
#define LIM_FRAME -4.0
#define LIM_MAX -5.0

// pass type
#define REGULAR -1
#define ZOOM -2
#define AFTER_ZOOM -3

// Барьер оптимизации: запрещает компилятору упрощать алгебраические выражения
float opt_barrier(float val) {
    return val + u_zero;
}

// Knuth TwoSum с барьером
vec2 ds_add(vec2 a, vec2 b) {
    float hi = a.x + b.x;
    float hi_b = opt_barrier(hi);
    float v = hi_b - a.x;
    float lo = (a.x - (hi_b - v)) + (b.x - v) + a.y + b.y;

    float hi_final = hi + lo;
    float lo_final = lo - (opt_barrier(hi_final) - hi);
    return vec2(hi_final, lo_final);
}

vec2 ds_sub(vec2 a, vec2 b) {
    return ds_add(a, vec2(-b.x, -b.y));
}

// Побитовый split без использования fma
vec2 split(float a) {
    uint u = floatBitsToUint(a);
    uint u_hi = u & 0xFFFFF000u;
    float a_hi = uintBitsToFloat(u_hi);
    float a_lo = a - a_hi;
    return vec2(a_hi, a_lo);
}

// Умножение DS (Dekker) для GLSL 3.00
vec2 ds_mul(vec2 a, vec2 b) {
    vec2 a_sp = split(a.x);
    vec2 b_sp = split(b.x);

    float c11 = a.x * b.x;
    float c21 = ((a_sp.x * b_sp.x - c11) + a_sp.x * b_sp.y + a_sp.y * b_sp.x) + a_sp.y * b_sp.y;
    float c2 = a.x * b.y + a.y * b.x;

    float t1 = c11 + c2;
    float t1_b = opt_barrier(t1);
    float e = t1_b - c11;
    float t2 = c21 + ((c2 - e) + (c11 - (t1_b - e))) + a.y * b.y;

    float hi = t1 + t2;
    float lo = t2 - (opt_barrier(hi) - t1);
    return vec2(hi, lo);
}

vec2 getSmoothIter64(vec2 dotZ, float iter) {
    if(dotZ.x <= 1.0)
        return vec2(iter, 0.0);
    float nu = log(log(dotZ.x) * u_const.y) * u_const.z;
    return vec2(iter + 1.0 - nu, 0.0);
}

vec3 getPaletteColor64(vec2 t) {
    return u_palette_a + u_palette_b * cos(u_const.x * (u_palette_c * t.x) + u_palette_d);
}

vec3 getPaletteColor(float t) {
    return u_palette_a + u_palette_b * cos(u_const.x * (u_palette_c * t) + u_palette_d);
}

float getSmoothIter(float dotZ, float iter) {
    if(dotZ <= 1.0)
        return iter;
    float nu = log(log(dotZ) * u_const.y) * u_const.z;
    return iter + 1.0 - nu;
}

void main() {
    int passType = u_pass_type;

    if(passType == ZOOM) {
        vec2 oldUV = vec2(0.5) + (gl_FragCoord.xy - u_resolution.xy) * u_resolution.zw;
        if(oldUV.x < 0.0 || oldUV.x > 1.0 || oldUV.y < 0.0 || oldUV.y > 1.0) {
            pc_color = vec4(0.0, 0.0, 0.0, 1.0);
            return;
        }

        vec4 data = texture(u_compute_result, oldUV);
        float status = round(data.w);
        bool statusNotInfEsc = status == NEVER || status == PREC_ERR || status == LIM_FRAME || status == LIM_MAX;
        bool dataIsBroken = data.y <= 0.0 || data.x <= 0.0;
        if(statusNotInfEsc || dataIsBroken) {
            pc_color = vec4(0.0, 0.0, 0.0, 1.0);
            return;
        }

        float t = getSmoothIter(data.y, data.x);
        pc_color = vec4(getPaletteColor(t), 1.0);
        return;
    }

    ivec2 pixelCoord = ivec2(gl_FragCoord.xy);
    vec4 data = texelFetch(u_compute_result, pixelCoord, 0);

    float status = data.w;

    if(status == INF_ESC) {
        vec2 t = getSmoothIter64(data.yz, data.x);
        pc_color = vec4(getPaletteColor64(t), 1.0);
        return;
    }

    if(status == PREC_ERR || status == LIM_MAX) {
        pc_color = vec4(0.0, 0.0, 0.0, 1.0);
        return;
    }

    if(status == LIM_FRAME || status == NEVER) {
        if(passType == REGULAR) {
            pc_color = vec4(0.0, 0.0, 0.0, 1.0);
            return;
        } else if(passType == AFTER_ZOOM) {
            discard;
        }
    }

    pc_color = vec4(0.0, 0.0, 0.0, 1.0);
}