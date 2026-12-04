/**
 * ==========================================================================
 * ARC REACTOR MARK IV / VI — MOTOR 3D INTERACTIVO WEBGL (SDF RAYMARCHING)
 * Geometría, proporciones, chasis cilíndrico azul cobalto translúcido (en espacio
 * lineal HDR) y matriz óptica de 33 NeoPixels fieles al prototipo de referencia.
 *
 * Sistema de coordenadas 3D (mundo):
 *   - El reactor descansa sobre el plano horizontal XZ (y = -HALF_H)
 *   - +Y = cara frontal luminosa (normal superior)
 *   - -Z = 12:00 (borde superior / conector Arduino 3-pin)
 *   - +Z = 6:00  (vértice inferior del triángulo invertido / pared frontal)
 *   - +X = 3:00  (derecha)
 * ==========================================================================
 */

(function () {
  'use strict';

  const VERTEX_SHADER_SRC = `
    attribute vec2 aPos;
    varying vec2 vUv;
    void main() {
      vUv = aPos * 0.5 + 0.5;
      gl_Position = vec4(aPos, 0.0, 1.0);
    }
  `;

  const FRAGMENT_SHADER_SRC = `
    precision highp float;

    varying vec2 vUv;

    uniform vec2 uResolution;
    uniform float uTime;
    uniform vec2 uRot;          // x: yaw (azimut), y: pitch (elevación desde el plano)
    uniform float uCenterPower; // 0..1.4
    uniform float uTriPower;    // 0..1.4
    uniform float uRingLeds[24];// 0..1.4 por LED del aro exterior
    uniform float uOverdrive;   // 0..1 (modo Unibeam)

    const float PI = 3.14159265359;
    const float TWO_PI = 6.28318530718;

    float smax(float a, float b, float k) {
      float h = max(k - abs(a - b), 0.0) / k;
      return max(a, b) + h * h * k * 0.25;
    }

    // Cilindro vertical (eje Y) con bisel suave en bordes superior e inferior
    float sdCappedCylinderY(vec3 p, float r, float halfH, float bevel) {
      vec2 d = abs(vec2(length(p.xz), p.y)) - vec2(r - bevel, halfH - bevel);
      return min(max(d.x, d.y), 0.0) + length(max(d, 0.0)) - bevel;
    }

    float sdRoundBox(vec3 p, vec3 b, float r) {
      vec3 q = abs(p) - b;
      return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
    }

    /**
     * Evalúa los 13 recortes ópticos exactos en el plano 2D de la cara superior:
     *   pFace = vec2(x, -z) -> +y es 12:00, -y es 6:00 (punta del triángulo)
     * Retorna vec4(dCenter, dTriBars, dOuterWindows, dAnyWindow)
     */
    vec4 evalFaceCutouts(vec2 p) {
      // Plegado exacto de simetría trigonal C3v (3 sectores de 120° centrados en 12:00, 4:00, 8:00)
      float ang = atan(p.x, p.y); // 0 en 12:00 (+y), horario positivo
      float sector = floor((ang + PI / 3.0) / (2.0 * PI / 3.0));
      float a = ang - sector * (2.0 * PI / 3.0); // [-PI/3, +PI/3]
      float rad = length(p);

      // Coordenada canónica en el medio-sector derecho (q.x >= 0)
      vec2 q = vec2(abs(sin(a)), cos(a)) * rad;

      // Normal hacia la costilla diagonal de los 3 vértices (2:00, 6:00, 10:00)
      const vec2 N_CORNER = vec2(0.5, -0.8660254);

      // Proporciones calibradas 1:1 con el reactor del video de referencia (radio = 1.0)
      const float R_WIN        = 0.885; // Radio interior del bisel circular exterior
      const float A_CENTER     = 0.212; // Apotema del triángulo equilátero central
      const float A_BAR_IN     = 0.346; // Borde interior de las 3 barras medias
      const float A_BAR_OUT    = 0.448; // Borde exterior de las 3 barras medias
      const float A_OUTER_IN   = 0.538; // Borde interior recto de las 9 ventanas perimetrales
      const float W_CORNER_BAR = 0.048; // Semi-ancho costilla de esquina (entre barras medias)
      const float W_CORNER_OUT = 0.050; // Semi-ancho costilla de esquina (entre cuñas exteriores)
      const float W_RADIAL_RIB = 0.048; // Semi-ancho de las 6 costillas radiales del aro exterior

      // Ángulo de las 2 costillas radiales por sector (~24.5° desde el eje de cada sector)
      const float ALPHA = 0.428;
      const vec2 N_STRUT = vec2(cos(ALPHA), -sin(ALPHA));

      // 1. Triángulo equilátero invertido central
      float t0 = p.y - A_CENTER;
      float t1 = dot(p, vec2(0.8660254, -0.5)) - A_CENTER;
      float t2 = dot(p, vec2(-0.8660254, -0.5)) - A_CENTER;
      float dCenter = smax(smax(t0, t1, 0.030), t2, 0.030);

      // 2. Tres barras trapezoidales medias (Capa 1)
      float dCornerBar = dot(q, N_CORNER) + W_CORNER_BAR;
      float dBarTop = q.y - A_BAR_OUT;
      float dBarBot = A_BAR_IN - q.y;
      float dTriBars = smax(smax(dBarTop, dBarBot, 0.016), dCornerBar, 0.016);

      // 3. Nueve ventanas perimetrales exteriores (3 por sector: 1 ancha + 2 cuñas)
      float dOuterCirc = rad - R_WIN;
      float dOuterBase = A_OUTER_IN - q.y;
      float sStrut = dot(q, N_STRUT);

      // 3a. Ventana ancha central del sector (12:00, 4:00, 8:00)
      float dMidWin = smax(smax(dOuterCirc, dOuterBase, 0.028), sStrut + W_RADIAL_RIB, 0.024);

      // 3b. Cuñas laterales del sector (10:30, 1:30, 2:45, 5:30, 6:30, 9:15)
      float dCornerOut = dot(q, N_CORNER) + W_CORNER_OUT;
      float dSideWin = smax(
        smax(dOuterCirc, dOuterBase, 0.026),
        smax(-sStrut + W_RADIAL_RIB, dCornerOut, 0.024),
        0.024
      );

      float dOuterWins = min(dMidWin, dSideWin);
      float dAny = min(dCenter, min(dTriBars, dOuterWins));

      return vec4(dCenter, dTriBars, dOuterWins, dAny);
    }

    // Escena 3D completa:
    //   matId 1.0 = Chasis cilíndrico 3D + costillas estructurales
    //   matId 2.0 = Difusores ópticos esmerilados (13 ventanas hundidas)
    //   matId 3.0 = Conector 3-pin Arduino a las 12:00 (-Z)
    //   matId 4.0 = Superficie de estudio debajo del reactor (y = -HALF_H)
    vec2 mapScene(vec3 p) {
      const float HALF_H = 0.255;
      const float RECESS = 0.032;

      float dCyl = sdCappedCylinderY(p, 1.0, HALF_H, 0.025);

      vec2 pFace = vec2(p.x, -p.z);
      vec4 cut = evalFaceCutouts(pFace);
      float dAnyWin = cut.w;

      // Cavidades 3D hundidas con paredes biseladas
      float cavityBottom = (HALF_H - RECESS) - p.y;
      float dCavity = smax(dAnyWin, cavityBottom, 0.009);
      float dChassis = max(dCyl, -dCavity);

      // Difusor esmerilado dentro de la cavidad
      float dDiffuser = max(dAnyWin - 0.004, abs(p.y - (HALF_H - RECESS - 0.004)) - 0.007);

      // Conector superior de 3 pines en las 12:00 (z = -1.032, cerca del borde superior como en el video)
      vec3 pConn = p - vec3(0.0, 0.115, -1.030);
      float dConnBody = sdRoundBox(pConn, vec3(0.064, 0.038, 0.048), 0.010);
      vec3 pPin = p - vec3(0.0, 0.115, -1.098);
      float px = mod(pPin.x + 0.020, 0.040) - 0.020;
      float dPins = sdRoundBox(vec3(px, pPin.y, pPin.z), vec3(0.005, 0.005, 0.032), 0.0018);
      dPins = max(dPins, abs(p.x) - 0.048);
      float dConn = min(dConnBody, dPins);

      // Plano de escritorio/estudio debajo del puck
      float dFloor = p.y + HALF_H;

      vec2 res = vec2(dChassis, 1.0);
      if (dDiffuser < res.x) res = vec2(dDiffuser, 2.0);
      if (dConn < res.x) res = vec2(dConn, 3.0);
      if (dFloor < res.x) res = vec2(dFloor, 4.0);
      return res;
    }

    vec3 calcNormal(vec3 p) {
      vec2 e = vec2(0.0014, -0.0014);
      return normalize(
        e.xyy * mapScene(p + e.xyy).x +
        e.yyx * mapScene(p + e.yyx).x +
        e.yxy * mapScene(p + e.yxy).x +
        e.xxx * mapScene(p + e.xxx).x
      );
    }

    // Muestrea los 24 LEDs SMD del anillo exterior en r = 0.755:
    // Difusión suave de PLA/acrílico esmerilado con 3 focos suaves en cada ventana grande (exacto al video!)
    vec2 sampleOuterRingLeds(vec2 pLed) {
      float hotspotAcc = 0.0;
      float diffuseAcc = 0.0;
      const float R_LEDS = 0.755;
      for (int i = 0; i < 24; i++) {
        float ang = float(i) * (TWO_PI / 24.0);
        vec2 lp = vec2(sin(ang), cos(ang)) * R_LEDS;
        vec2 d = pLed - lp;
        float dist2 = dot(d, d);
        float pwr = uRingLeds[i];
        // Foco suavemente difuminado por el panel translúcido (sin efecto "canica" dura)
        hotspotAcc += pwr * exp(-dist2 * 76.0);
        // Dispersión cian-turquesa amplia dentro de cada ventana
        diffuseAcc += pwr * exp(-dist2 * 18.0);
      }
      return vec2(hotspotAcc, diffuseAcc);
    }

    // Muestrea los LEDs detrás de las 3 barras medias del triángulo
    float sampleMiddleTriLeds(vec2 pLed) {
      if (uTriPower <= 0.001) return 0.0;
      float ang = atan(pLed.x, pLed.y);
      float sector = floor((ang + PI / 3.0) / (2.0 * PI / 3.0));
      float a = ang - sector * (2.0 * PI / 3.0);
      vec2 q = vec2(sin(a), cos(a)) * length(pLed);

      vec2 d0 = q - vec2(0.0, 0.398);
      vec2 d1 = q - vec2(0.24, 0.398);
      vec2 d2 = q - vec2(-0.24, 0.398);
      float acc =
        exp(-dot(d0, d0) * 28.0) * 0.45 +
        exp(-dot(d1, d1) * 28.0) * 0.42 +
        exp(-dot(d2, d2) * 28.0) * 0.42;
      return uTriPower * (0.72 + 0.48 * acc);
    }

    float avgRingPower() {
      float s = 0.0;
      for (int i = 0; i < 24; i++) s += uRingLeds[i];
      return s / 24.0;
    }

    // Emisión HDR lineal de los difusores ópticos (blanco hielo intenso + focos cian-aqua difusos del video)
    vec3 evalDiffuserColor(vec3 pos, vec3 rd, vec4 cut, float diffKey, float chassisPower) {
      vec2 pFace = vec2(pos.x, -pos.z);
      vec2 rdFace = vec2(rd.x, -rd.z);
      // Paralaje físico real: el PCB con los NeoPixels está ligeramente debajo del difusor
      vec2 pLed = pFace + rdFace * (0.048 / max(abs(rd.y), 0.35));

      float dC = cut.x;
      float dT = cut.y;
      float dO = cut.z;

      // Difusor blanco esmerilado apagado + sangrado sutil azul interno durante ignición intermedia
      vec3 unlitDiffuser = vec3(0.22, 0.25, 0.32) * (0.38 + 0.56 * diffKey)
                         + vec3(0.010, 0.032, 0.22) * chassisPower;

      // 1. Triángulo central: blanco-hielo puro y brillante
      if (dC <= dT && dC <= dO) {
        if (uCenterPower < 0.02) return unlitDiffuser;
        float edgeBevel = smoothstep(0.0, -0.028, dC);
        float coreSpot = 0.90 + 0.35 * exp(-dot(pLed, pLed) * 10.0);
        float pwr = uCenterPower * coreSpot * (0.75 + 0.25 * edgeBevel);
        vec3 cyanEdge = vec3(0.08, 0.92, 1.0);
        vec3 pureWhite = vec3(1.0, 1.0, 1.0);
        vec3 col = mix(cyanEdge, pureWhite, smoothstep(0.18, 0.72, pwr));
        vec3 hdrEmit = col * (3.2 + 2.4 * uOverdrive) * clamp(uCenterPower, 0.0, 1.4);
        return mix(unlitDiffuser, hdrEmit, smoothstep(0.02, 0.20, uCenterPower));
      }

      // 2. Tres barras medias: blanco-hielo intenso y nítido
      if (dT <= dO) {
        if (uTriPower < 0.02) return unlitDiffuser;
        float edgeBevel = smoothstep(0.0, -0.020, dT);
        float pwr = sampleMiddleTriLeds(pLed) * (0.76 + 0.24 * edgeBevel);
        vec3 cyanEdge = vec3(0.06, 0.88, 1.0);
        vec3 pureWhite = vec3(1.0, 1.0, 1.0);
        vec3 col = mix(cyanEdge, pureWhite, smoothstep(0.20, 0.78, pwr));
        vec3 hdrEmit = col * (2.9 + 2.2 * uOverdrive) * clamp(uTriPower, 0.0, 1.4);
        return mix(unlitDiffuser, hdrEmit, smoothstep(0.02, 0.20, uTriPower));
      }

      // 3. Nueve ventanas exteriores: focos suaves blanco-menta sobre cian-aqua saturado (exacto al video!)
      vec2 ringSample = sampleOuterRingLeds(pLed);
      float hot = ringSample.x;
      float diff = ringSample.y;
      float totalLed = clamp(diff * 0.40 + hot * 0.85, 0.0, 2.2);

      if (totalLed < 0.03) return unlitDiffuser;

      float edgeBevel = smoothstep(0.0, -0.026, dO);
      vec3 deepCyan  = vec3(0.005, 0.52, 0.94);
      vec3 aquaMint  = vec3(0.08, 0.96, 0.90);
      vec3 ledWhite  = vec3(0.98, 1.00, 1.00);

      vec3 winCol = mix(deepCyan, aquaMint, smoothstep(0.28, 1.25, diff));
      winCol = mix(winCol, ledWhite, smoothstep(0.42, 1.18, hot + uOverdrive * 0.65));

      float hdrGain = (0.95 + 2.25 * clamp(hot * 0.85 + diff * 0.24, 0.0, 1.5)) * (0.76 + 0.24 * edgeBevel);
      hdrGain *= (1.0 + 0.75 * uOverdrive);

      return mix(unlitDiffuser, winCol * hdrGain, smoothstep(0.03, 0.22, totalLed));
    }

    void main() {
      vec2 uv = (gl_FragCoord.xy - 0.5 * uResolution.xy) / min(uResolution.x, uResolution.y);

      // Cámara orbital esférica estándar (sin roll extraño al rotar)
      // Por defecto: yaw = 0, pitch = 0.96 (~55° sobre el escritorio = 35° desde cenital, igual al video!)
      float yaw = uRot.x;
      float pitch = clamp(uRot.y, 0.08, 1.52);

      float camDist = 4.75;
      vec3 ro = vec3(
        camDist * sin(yaw) * cos(pitch),
        camDist * sin(pitch),
        camDist * cos(yaw) * cos(pitch)
      );
      vec3 ta = vec3(0.0, 0.02, -0.06);
      vec3 ww = normalize(ta - ro);
      vec3 uu = normalize(cross(ww, vec3(0.0, 1.0, 0.0)));
      vec3 vv = cross(uu, ww);

      vec3 rd = normalize(uv.x * uu + uv.y * vv + 2.05 * ww);

      float ringAvg = avgRingPower();
      float totalPower = clamp(uCenterPower * 0.34 + uTriPower * 0.34 + ringAvg * 0.42, 0.0, 1.35);
      float chassisPower = clamp(uCenterPower * 0.50 + uTriPower * 0.50 + ringAvg * 0.45, 0.0, 1.20);

      // Fondo oscuro limpio de estudio (espacio lineal)
      vec3 bgCol = vec3(0.0025, 0.0045, 0.0115);

      // Raymarching
      float t = 0.0;
      float matId = -1.0;
      vec3 hitPos = vec3(0.0);
      bool hit = false;

      for (int i = 0; i < 88; i++) {
        vec3 p = ro + rd * t;
        vec2 h = mapScene(p);
        if (h.x < 0.0011) {
          hitPos = p;
          matId = h.y;
          hit = true;
          break;
        }
        t += h.x * 0.92;
        if (t > 10.0) break;
      }

      vec3 col = bgCol;

      if (hit) {
        vec3 n = calcNormal(hitPos);
        vec3 viewDir = -rd;
        vec3 keyLight = normalize(vec3(0.35, 0.88, 0.38));
        vec3 fillLight = normalize(vec3(-0.60, 0.42, -0.45));
        float diffKey = max(dot(n, keyLight), 0.0);
        float diffFill = max(dot(n, fillLight), 0.0);
        float fresnel = pow(1.0 - max(dot(n, viewDir), 0.0), 3.4);

        if (matId == 1.0) {
          // --- CHASIS 3D TRANSLÚCIDO AZUL REY / COBALTO PROFUNDO (EN ESPACIO LINEAL REAL!) ---
          vec2 pFace = vec2(hitPos.x, -hitPos.z);
          vec4 cut = evalFaceCutouts(pFace);
          float distToWin = max(cut.w, 0.0);

          // Micro-líneas horizontales de impresión 3D FDM en la pared cilíndrica
          float isSideWall = 1.0 - abs(n.y);
          float layerLines = sin(hitPos.y * 280.0) * 0.004 * isSideWall;

          // Apagado: PLA gris-blanco mate en espacio lineal
          vec3 offShell = vec3(0.14, 0.16, 0.22);

          // Encendido: AZUL REY / COBALTO SATURADO (lineal -> tras gamma 1/2.2 da #1638e8 - #264ef5 exacto al video!)
          float wallGrad = smoothstep(-0.26, 0.25, hitPos.y);
          vec3 deepCobalt = vec3(0.003, 0.018, 0.34);
          vec3 royalBlue  = vec3(0.009, 0.048, 0.78);
          vec3 periEdge   = vec3(0.022, 0.072, 0.96);

          float edgeProx = exp(-distToWin * 20.0);
          vec3 litShell = mix(deepCobalt, royalBlue, 0.35 + 0.65 * wallGrad);
          litShell = mix(litShell, periEdge, edgeProx * 0.28 * step(0.18, hitPos.y));

          // Paredes internas verticales de las cavidades hundidas (capturan el resplandor cian del difusor!)
          float isInnerPocketWall = step(length(hitPos.xz), 0.90) * isSideWall * step(0.19, hitPos.y);

          // Sombreado 3D con volumen claro en el cilindro
          float shade = 0.36 + 0.56 * diffKey + 0.14 * diffFill;
          vec3 baseCol = mix(offShell * shade, litShell * (0.45 + 0.55 * shade), clamp(chassisPower, 0.0, 1.0));
          baseCol = max(baseCol + layerLines, 0.0);

          // Dispersión subsuperficial interna (hace que el chasis emita su propio azul cobalto intenso!)
          vec3 sss = mix(deepCobalt, royalBlue, wallGrad) * (0.42 + 0.20 * uOverdrive) * chassisPower;

          // Rebote cian dentro de las paredes hundidas de las ventanas activas
          float localInnerLit = clamp(
            uCenterPower * step(cut.x, 0.025) +
            uTriPower    * step(cut.y, 0.025) +
            ringAvg      * step(cut.z, 0.025),
            0.0, 1.0
          );
          vec3 pocketBounce = vec3(0.06, 0.72, 1.0) * isInnerPocketWall * localInnerLit * 0.75;

          // Brillo especular controlado sobre el bisel superior
          vec3 hVec = normalize(keyLight + viewDir);
          float spec = pow(max(dot(n, hVec), 0.0), 42.0) * 0.06;
          vec3 rim = vec3(0.04, 0.18, 0.95) * fresnel * (0.08 + 0.18 * chassisPower);

          col = baseCol + sss + pocketBounce + spec + rim;
        }
        else if (matId == 2.0) {
          // --- DIFUSORES ÓPTICOS HUNDIDOS (HDR) ---
          vec2 pFace = vec2(hitPos.x, -hitPos.z);
          vec4 cut = evalFaceCutouts(pFace);
          col = evalDiffuserColor(hitPos, rd, cut, diffKey, chassisPower);
        }
        else if (matId == 3.0) {
          // --- CONECTOR 3-PIN ARDUINO A LAS 12:00 ---
          bool isMetalPin = hitPos.z < -1.080;
          vec3 base = isMetalPin ? vec3(0.55, 0.60, 0.72) : vec3(0.03, 0.04, 0.07);
          vec3 hVec = normalize(keyLight + viewDir);
          float spec = pow(max(dot(n, hVec), 0.0), isMetalPin ? 64.0 : 22.0) * (isMetalPin ? 0.45 : 0.08);
          vec3 bounce = vec3(0.015, 0.055, 0.65) * chassisPower * 0.35;
          col = base * (0.35 + 0.68 * diffKey) + spec + bounce;
        }
        else if (matId == 4.0) {
          // --- SUPERFICIE OSCURA DE LABORATORIO CON HALO AZUL PROYECTADO ---
          float r = length(hitPos.xz);
          float ao = smoothstep(0.92, 1.24, r);
          // Halo eléctrico azul-índigo proyectado alrededor del cilindro (exacto al escritorio del video!)
          float spillBroad = exp(-max(r - 0.95, 0.0) * 1.45) * (0.03 + 0.42 * chassisPower);
          float spillTight = exp(-max(r - 0.98, 0.0) * 3.80) * (0.02 + 0.22 * totalPower);

          float grain = fract(sin(dot(floor(hitPos.xz * 75.0), vec2(12.9898, 78.233))) * 43758.5453) * 0.0025;
          vec3 floorCol = vec3(0.004, 0.006, 0.013) + grain;
          floorCol *= mix(0.18, 1.0, ao);
          floorCol += vec3(0.016, 0.055, 0.72) * spillBroad * (0.32 + 0.68 * ao);
          floorCol += vec3(0.020, 0.38, 0.95) * spillTight * ao;

          float floorFade = smoothstep(3.4, 1.55, r);
          col = mix(bgCol, floorCol, floorFade);
        }
      }

      // Halo atmosférico muy sutil SOLO en el fondo/suelo alrededor de la silueta (mantiene las costillas nítidas!)
      if (totalPower > 0.02 && (!hit || matId == 4.0)) {
        float rScreen = length(uv);
        col += vec3(0.015, 0.075, 0.62) * exp(-rScreen * rScreen * 5.8) * chassisPower * (0.12 + 0.14 * uOverdrive);
      }

      // Tone mapping HDR por canal suave (permite blanco puro #ffffff en ventanas y conserva azul cobalto saturado!)
      col = col / (1.0 + 0.42 * col);
      // Pequeño empujón en altas luces para que el blanco del núcleo llegue a 1.0 limpio
      col = min(col * 1.08, 1.0);
      col = pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2));

      // Viñeteado sutil en esquinas del viewport
      float vig = smoothstep(1.00, 0.50, length(vUv - 0.5) * 1.12);
      col = mix(vec3(0.018, 0.030, 0.062), col, 0.32 + 0.68 * vig);

      gl_FragColor = vec4(col, 1.0);
    }
  `;

  function compileShader(gl, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.error('ArcReactor3D shader error:', gl.getShaderInfoLog(shader));
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  function createProgram(gl, vsSrc, fsSrc) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) return null;
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.error('ArcReactor3D link error:', gl.getProgramInfoLog(prog));
      gl.deleteProgram(prog);
      return null;
    }
    return prog;
  }

  /**
   * Inicializa el Reactor ARC Mark IV / VI 3D interactivo dentro de #triangular-reactor-demo
   */
  window.initArcReactorMark4_3D = function initArcReactorMark4_3D() {
    const container = document.getElementById('triangular-reactor-demo');
    const canvas = document.getElementById('triangular-reactor-canvas');
    const modeBadge = document.getElementById('triangular-mode-badge');
    const triggerIgnitionBtn = document.getElementById('btn-trigger-triangular-ignition');
    const toggleModeBtn = document.getElementById('btn-toggle-triangular-mode');
    const resetViewBtn = document.getElementById('btn-reset-triangular-view');

    if (!container || !canvas) return;

    const RING_COUNT = 24;
    const DEFAULT_YAW = 0.0;
    const DEFAULT_PITCH = 0.96; // ~55° sobre el escritorio (35° desde cenital, igual al video!)

    const state = {
      centerTarget: 1.08,
      triTarget: 1.05,
      ringTargets: new Float32Array(RING_COUNT).fill(1.0),
      centerCurr: 1.08,
      triCurr: 1.05,
      ringCurr: new Float32Array(RING_COUNT).fill(1.0),
      overdriveTarget: 0.0,
      overdriveCurr: 0.0,

      yawTarget: DEFAULT_YAW,
      pitchTarget: DEFAULT_PITCH,
      yawCurr: DEFAULT_YAW,
      pitchCurr: DEFAULT_PITCH,
      isDragging: false,
      hasDragged: false,
      lastX: 0,
      lastY: 0,
      lastInteractionTime: 0,

      modeIndex: 0,
      isIgniting: false
    };

    const triModes = [
      { id: 'stable', name: 'Núcleo Estable (Nuevo Elemento)', dot: 'dot-blue' },
      { id: 'vortex', name: 'Flujo de Plasma Perimetral (Vórtice)', dot: 'dot-cyan' },
      { id: 'resonance', name: 'Resonancia Trifásica Continua', dot: 'dot-emerald' },
      { id: 'unibeam', name: 'Sobrecarga Repulsora (Unibeam Max)', dot: 'dot-amber' }
    ];

    function notify(msg) {
      if (typeof window.showToast === 'function') {
        window.showToast(msg);
      }
    }

    function updateTriBadge(text, dotClass) {
      if (!modeBadge) return;
      const dot = dotClass || triModes[state.modeIndex].dot;
      const title = text || `Estado: ${triModes[state.modeIndex].name}`;
      modeBadge.innerHTML = `<span class="indicator-dot ${dot}"></span><span class="mode-text">${title}</span>`;
    }

    function setLayerCenter(on, level = 1.08) {
      state.centerTarget = on ? level : 0.0;
    }

    function setLayerTriangle(on, level = 1.05) {
      state.triTarget = on ? level : 0.0;
    }

    function setLayerRing(on, level = 1.0) {
      const v = on ? level : 0.0;
      for (let i = 0; i < RING_COUNT; i++) state.ringTargets[i] = v;
    }

    function setAll(on) {
      setLayerCenter(on);
      setLayerTriangle(on);
      setLayerRing(on);
      state.overdriveTarget = 0.0;
    }

    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    async function runIgnitionSequence() {
      if (state.isIgniting) return;
      state.isIgniting = true;
      state.overdriveTarget = 0.0;

      setAll(false);
      updateTriBadge('Iniciando ignición de nuevo elemento...', 'dot-amber');
      await sleep(180);

      for (let ciclo = 1; ciclo <= 3; ciclo++) {
        updateTriBadge(`Ignición: Onda ${ciclo} de 3 (Centro → Triángulo → Aro)...`, 'dot-amber');

        setLayerCenter(true, 1.15);
        await sleep(200);

        setLayerTriangle(true, 1.10);
        await sleep(220);

        setLayerRing(true, 1.05);
        await sleep(340);

        setLayerCenter(false);
        await sleep(140);

        setLayerTriangle(false);
        await sleep(140);

        setLayerRing(false);
        await sleep(260);
      }

      updateTriBadge('¡Sincronización completa! Encendido definitivo...', 'dot-cyan');
      setLayerCenter(true, 1.15);
      await sleep(160);
      setLayerTriangle(true, 1.10);
      await sleep(160);
      setLayerRing(true, 1.0);

      state.isIgniting = false;
      state.modeIndex = 0;
      updateTriBadge('Estado: Núcleo Estable (Nuevo Elemento Activo)', 'dot-blue');
      notify('⚡ ¡Ignición completada! 33 NeoPixels 3D sincronizados y activos.');
    }

    function cycleTriMode() {
      if (state.isIgniting) return;
      state.modeIndex = (state.modeIndex + 1) % triModes.length;
      setAll(true);
      updateTriBadge();
      notify(`Reactor Triangular 3D: ${triModes[state.modeIndex].name}`);
    }

    function resetCameraView() {
      state.yawTarget = DEFAULT_YAW;
      state.pitchTarget = DEFAULT_PITCH;
      state.lastInteractionTime = performance.now();
    }

    // --- Controles orbitales 3D (Mouse + Touch) ---
    function onPointerDown(e) {
      if (e.target && e.target.closest && e.target.closest('button')) return;
      state.isDragging = true;
      state.hasDragged = false;
      state.lastX = e.clientX;
      state.lastY = e.clientY;
      state.lastInteractionTime = performance.now();
      container.classList.add('is-dragging');
      if (canvas.setPointerCapture && e.pointerId !== undefined) {
        try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
      }
    }

    function onPointerMove(e) {
      if (!state.isDragging) return;
      const dx = e.clientX - state.lastX;
      const dy = e.clientY - state.lastY;
      if (Math.abs(dx) + Math.abs(dy) > 3) {
        state.hasDragged = true;
      }
      state.lastX = e.clientX;
      state.lastY = e.clientY;

      state.yawTarget -= dx * 0.011;
      state.pitchTarget = Math.max(0.12, Math.min(1.50, state.pitchTarget + dy * 0.010));
      state.lastInteractionTime = performance.now();
    }

    function onPointerUp(e) {
      if (!state.isDragging) return;
      state.isDragging = false;
      container.classList.remove('is-dragging');
      if (canvas.releasePointerCapture && e.pointerId !== undefined) {
        try { canvas.releasePointerCapture(e.pointerId); } catch (_) {}
      }
      if (!state.hasDragged && !state.isIgniting) {
        runIgnitionSequence();
      }
    }

    canvas.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      resetCameraView();
    });

    if (triggerIgnitionBtn) {
      triggerIgnitionBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        runIgnitionSequence();
      });
    }

    if (toggleModeBtn) {
      toggleModeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        cycleTriMode();
      });
    }

    if (resetViewBtn) {
      resetViewBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        resetCameraView();
      });
    }

    // --- Inicialización de WebGL ---
    const gl = canvas.getContext('webgl', {
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true
    }) || canvas.getContext('experimental-webgl', { preserveDrawingBuffer: true });

    if (!gl) {
      init2DFallback(canvas);
      updateTriBadge();
      return;
    }

    const program = createProgram(gl, VERTEX_SHADER_SRC, FRAGMENT_SHADER_SRC);
    if (!program) {
      init2DFallback(canvas);
      updateTriBadge();
      return;
    }

    const quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );

    const aPosLoc = gl.getAttribLocation(program, 'aPos');
    const uResLoc = gl.getUniformLocation(program, 'uResolution');
    const uTimeLoc = gl.getUniformLocation(program, 'uTime');
    const uRotLoc = gl.getUniformLocation(program, 'uRot');
    const uCenterLoc = gl.getUniformLocation(program, 'uCenterPower');
    const uTriLoc = gl.getUniformLocation(program, 'uTriPower');
    const uRingLoc = gl.getUniformLocation(program, 'uRingLeds');
    const uOverdriveLoc = gl.getUniformLocation(program, 'uOverdrive');

    function resizeCanvas() {
      const rect = container.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return false;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.round(rect.width * dpr);
      const targetH = Math.round(rect.height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      gl.viewport(0, 0, canvas.width, canvas.height);
      return true;
    }

    function updateContinuousMode(nowSec) {
      if (state.isIgniting) return;
      const mode = triModes[state.modeIndex].id;

      if (mode === 'stable') {
        const breath = Math.sin(nowSec * 2.2) * 0.05 + 0.99;
        state.centerTarget = 1.08 * breath;
        state.triTarget = 1.05 * breath;
        state.overdriveTarget = 0.0;
        for (let i = 0; i < RING_COUNT; i++) {
          const micro = Math.sin(nowSec * 2.8 + i * 0.52) * 0.04;
          state.ringTargets[i] = 1.00 * breath + micro;
        }
      } else if (mode === 'vortex') {
        const head = (nowSec * 15.0) % RING_COUNT;
        const tail = 8.0;
        state.overdriveTarget = 0.0;
        state.centerTarget = 1.08;
        state.triTarget = 0.65 + 0.35 * (Math.sin(nowSec * 4.5) * 0.5 + 0.5);
        for (let i = 0; i < RING_COUNT; i++) {
          let dist = head - i;
          if (dist < 0) dist += RING_COUNT;
          if (dist < tail) {
            const ratio = 1.0 - dist / tail;
            state.ringTargets[i] = 0.10 + 1.25 * ratio * ratio;
          } else {
            state.ringTargets[i] = 0.05;
          }
        }
      } else if (mode === 'resonance') {
        const phase = (nowSec * 1.45) % 3.0;
        state.overdriveTarget = 0.0;
        state.centerTarget = Math.max(0.02, 1.18 - Math.abs(phase - 0.5) * 1.65);
        state.triTarget = Math.max(0.02, 1.14 - Math.abs(phase - 1.5) * 1.65);
        const ringWave = Math.max(0.02, 1.12 - Math.abs(phase - 2.5) * 1.65);
        for (let i = 0; i < RING_COUNT; i++) {
          state.ringTargets[i] = ringWave;
        }
      } else if (mode === 'unibeam') {
        const flash = Math.sin(nowSec * 7.5) * 0.14 + 1.24;
        state.centerTarget = flash * 1.10;
        state.triTarget = flash * 1.06;
        state.overdriveTarget = 0.85 + Math.sin(nowSec * 7.5) * 0.15;
        for (let i = 0; i < RING_COUNT; i++) {
          state.ringTargets[i] = flash;
        }
      }
    }

    // API de auditoría visual y control externo
    window.__arcReactorMark4 = {
      setCamera(yaw, pitch) {
        state.yawTarget = state.yawCurr = yaw;
        state.pitchTarget = state.pitchCurr = pitch;
      },
      setStage(center, tri, ring, overdrive = 0) {
        state.isIgniting = true;
        state.centerTarget = state.centerCurr = center;
        state.triTarget = state.triCurr = tri;
        state.overdriveTarget = state.overdriveCurr = overdrive;
        for (let i = 0; i < RING_COUNT; i++) {
          state.ringTargets[i] = state.ringCurr[i] = ring;
        }
      },
      setVortexSnapshot(headIdx) {
        state.isIgniting = true;
        state.centerTarget = state.centerCurr = 1.08;
        state.triTarget = state.triCurr = 0.92;
        state.overdriveTarget = state.overdriveCurr = 0.0;
        const tail = 8.0;
        for (let i = 0; i < RING_COUNT; i++) {
          let dist = headIdx - i;
          if (dist < 0) dist += RING_COUNT;
          const v = dist < tail ? (0.10 + 1.25 * Math.pow(1.0 - dist / tail, 2)) : 0.05;
          state.ringTargets[i] = state.ringCurr[i] = v;
        }
      },
      renderNow() {
        drawFrame(performance.now());
      }
    };

    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    function drawFrame(nowMs) {
      if (!resizeCanvas()) return;

      const nowSec = nowMs * 0.001;
      updateContinuousMode(nowSec);

      const lerpLed = 0.18;
      state.centerCurr += (state.centerTarget - state.centerCurr) * lerpLed;
      state.triCurr += (state.triTarget - state.triCurr) * lerpLed;
      state.overdriveCurr += (state.overdriveTarget - state.overdriveCurr) * 0.14;
      for (let i = 0; i < RING_COUNT; i++) {
        state.ringCurr[i] += (state.ringTargets[i] - state.ringCurr[i]) * lerpLed;
      }

      let idleYawOffset = 0.0;
      let idlePitchOffset = 0.0;
      if (!prefersReducedMotion && !state.isDragging && !state.isIgniting && (nowMs - state.lastInteractionTime) > 3000) {
        idleYawOffset = Math.sin(nowSec * 0.55) * 0.14;
        idlePitchOffset = Math.cos(nowSec * 0.42) * 0.04;
      }

      state.yawCurr += (state.yawTarget + idleYawOffset - state.yawCurr) * 0.10;
      state.pitchCurr += (state.pitchTarget + idlePitchOffset - state.pitchCurr) * 0.10;

      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
      gl.enableVertexAttribArray(aPosLoc);
      gl.vertexAttribPointer(aPosLoc, 2, gl.FLOAT, false, 0, 0);

      gl.uniform2f(uResLoc, canvas.width, canvas.height);
      gl.uniform1f(uTimeLoc, nowSec);
      gl.uniform2f(uRotLoc, state.yawCurr, state.pitchCurr);
      gl.uniform1f(uCenterLoc, state.centerCurr);
      gl.uniform1f(uTriLoc, state.triCurr);
      gl.uniform1fv(uRingLoc, state.ringCurr);
      gl.uniform1f(uOverdriveLoc, state.overdriveCurr);

      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    function loop(nowMs) {
      const labSection = document.getElementById('personal-lab');
      const isVisible = !labSection || labSection.offsetParent !== null;
      if (isVisible) {
        drawFrame(nowMs);
      }
      requestAnimationFrame(loop);
    }

    updateTriBadge();
    requestAnimationFrame(loop);
  };

  function init2DFallback(canvas) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    canvas.width = 300;
    canvas.height = 245;
    ctx.fillStyle = '#060b16';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.beginPath();
    ctx.arc(150, 122, 92, 0, Math.PI * 2);
    ctx.fillStyle = '#1d4ed8';
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(108, 94);
    ctx.lineTo(192, 94);
    ctx.lineTo(150, 168);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
  }
})();
