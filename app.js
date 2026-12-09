const $ = id => document.getElementById(id);
const luts = LOOKS.map(l => Uint8Array.from(atob(l.lut), c => c.charCodeAt(0)));
let look = 0, source = null, pixels = null;

// Nội suy ba chiều trên lưới LUT
function apply(src, lut, power) {
  const out = new ImageData(src.width, src.height), s = src.data, d = out.data;
  const n = LUT_SIZE, k = (n - 1) / 255, step = [3, 3 * n, 3 * n * n];
  for (let i = 0; i < s.length; i += 4) {
    const r = s[i] * k, g = s[i + 1] * k, b = s[i + 2] * k;
    const r0 = Math.min(r | 0, n - 2), g0 = Math.min(g | 0, n - 2), b0 = Math.min(b | 0, n - 2);
    const fr = r - r0, fg = g - g0, fb = b - b0;
    const o = r0 * step[0] + g0 * step[1] + b0 * step[2];
    for (let c = 0; c < 3; c++) {
      const p = o + c;
      const x00 = lut[p] + (lut[p + step[0]] - lut[p]) * fr;
      const x10 = lut[p + step[1]] + (lut[p + step[1] + step[0]] - lut[p + step[1]]) * fr;
      const x01 = lut[p + step[2]] + (lut[p + step[2] + step[0]] - lut[p + step[2]]) * fr;
      const q = p + step[1] + step[2];
      const x11 = lut[q] + (lut[q + step[0]] - lut[q]) * fr;
      const y0 = x00 + (x10 - x00) * fg, y1 = x01 + (x11 - x01) * fg;
      d[i + c] = s[i + c] + (y0 + (y1 - y0) * fb - s[i + c]) * power;
    }
    d[i + 3] = s[i + 3];
  }
  return out;
}

function draw(canvas, img, max) {
  const scale = Math.min(1, max / Math.max(img.width, img.height));
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

// Đổi màu bằng GPU (WebGL); máy không hỗ trợ thì tính bằng CPU như trên
const gpu = (() => {
  const cv = document.createElement("canvas");
  const gl = cv.getContext("webgl", { preserveDrawingBuffer: true });
  if (!gl) return null;
  const n = LUT_SIZE;
  const prog = gl.createProgram();
  [[gl.VERTEX_SHADER, "attribute vec2 p;varying vec2 v;void main(){v=vec2(p.x+1.,1.-p.y)/2.;gl_Position=vec4(p,0.,1.);}"],
   [gl.FRAGMENT_SHADER, `precision mediump float;varying vec2 v;uniform sampler2D img,lut;uniform float power;const float n=${n}.;
    vec3 at(vec3 c,float b){return texture2D(lut,vec2((b*n+c.r*(n-1.)+.5)/(n*n),(c.g*(n-1.)+.5)/n)).rgb;}
    void main(){vec3 c=texture2D(img,v).rgb;float b=c.b*(n-1.);
    vec3 o=mix(at(c,floor(b)),at(c,min(floor(b)+1.,n-1.)),fract(b));gl_FragColor=vec4(mix(c,o,power),1.);}`]
  ].forEach(([type, src]) => { const sh = gl.createShader(type); gl.shaderSource(sh, src); gl.compileShader(sh); gl.attachShader(prog, sh); });
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.uniform1i(gl.getUniformLocation(prog, "lut"), 1);
  const uPower = gl.getUniformLocation(prog, "power");
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  function texture(unit) {
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
    return t;
  }
  const lutTex = luts.map(lut => {
    const t = texture(1), a = new Uint8Array(lut.length);
    for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
      const from = 3 * (r + n * g + n * n * b), to = 3 * (b * n + r + g * n * n);
      a.set(lut.subarray(from, from + 3), to);
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, n * n, n, 0, gl.RGB, gl.UNSIGNED_BYTE, a);
    return t;
  });
  const imgTex = texture(0);
  let current = null, version = -1;
  return (target, src, ver, i, power) => {
    if (current !== src || version !== ver) {
      current = src; version = ver;
      cv.width = src.width; cv.height = src.height;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, imgTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, src);
    }
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, lutTex[i]);
    gl.uniform1f(uPower, power);
    gl.viewport(0, 0, cv.width, cv.height);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    target.getContext("2d").drawImage(cv, 0, 0, target.width, target.height);
  };
})();

let loads = 0;
function paint(target, src, pix, ver, i, power) {
  if (gpu) gpu(target, src, ver, i, power);
  else target.getContext("2d").putImageData(apply(pix, luts[i], power), 0, 0);
}

let pending = false;
function render() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => {
    pending = false;
    if (!pixels) return;
    paint($("after"), $("before"), pixels, loads, look, $("power").value / 100);
  });
}

function load(url) {
  const img = new Image();
  img.onload = () => {
    source = img;
    pixels = draw($("before"), img, 1200);
    draw($("after"), img, 1200);
    $("stage").style.aspectRatio = img.width + " / " + img.height;
    loads++;
    render();
  };
  img.onerror = () => alert("Không đọc được ảnh này. Hãy thử ảnh JPG hoặc PNG.");
  img.src = url;
}

let group = GROUPS[0].id;
function pick(i) {
  look = i;
  $("lookLabel").textContent = LOOKS[i].name.toUpperCase();
  [...$("chips").children].forEach(b => b.classList.toggle("on", +b.dataset.i === i));
  render();
}

// Chỉ dựng 10 màu của nhóm đang xem để điện thoại không bị nặng
function show(id) {
  group = id;
  document.querySelectorAll(".groups button").forEach(b => b.classList.toggle("on", b.dataset.g === id));
  $("chips").textContent = "";
  $("grid").textContent = "";
  LOOKS.forEach((l, i) => {
    if (l.group !== id) return;
    const n = $("chips").children.length;
    const b = document.createElement("button");
    b.textContent = l.name;
    b.dataset.i = i;
    b.onclick = () => pick(i);
    $("chips").append(b);

    const scene = n % PHOTOS.length;
    const card = document.createElement("article");
    card.className = "card";
    card.innerHTML = `<canvas></canvas><div><h3>${l.name}</h3><p>${l.tag}</p></div>`;
    card.onclick = () => { pick(i); $("thumbs").children[scene].click(); $("thu").scrollIntoView(); };
    $("grid").append(card);
    const img = new Image();
    img.onload = () => {
      if (!card.isConnected) return;
      const c = card.querySelector("canvas");
      const pix = draw(c, img, 600);
      paint(c, img, pix, 0, i, 1);
    };
    img.src = PHOTOS[scene];
  });
}

document.querySelectorAll(".groups").forEach(box => GROUPS.forEach(g => {
  const b = document.createElement("button");
  b.textContent = g.name;
  b.dataset.g = g.id;
  b.onclick = () => { show(g.id); pick(LOOKS.findIndex(l => l.group === g.id)); };
  box.append(b);
}));

const SCENES = ["Chân dung", "Hoàng hôn", "Phố đêm", "Du lịch", "Cà phê"];
PHOTOS.forEach((src, i) => {
  const t = new Image();
  t.src = src;
  t.alt = "Ảnh mẫu " + (i + 1);
  t.onclick = () => {
    $("thumbs").querySelectorAll("img").forEach(x => x.classList.toggle("on", x === t));
    load(src);
  };
  const f = document.createElement("figure");
  f.append(t, Object.assign(document.createElement("figcaption"), { textContent: SCENES[i] || "" }));
  f.onclick = t.onclick;
  t.onclick = null;
  $("thumbs").append(f);
});

$("split").oninput = e => {
  $("after").style.clipPath = `inset(0 0 0 ${e.target.value}%)`;
  $("line").style.left = e.target.value + "%";
};
$("power").oninput = render;
$("file").onchange = e => { const f = e.target.files[0]; if (f) load(URL.createObjectURL(f)); };

const PACKS = [
  { title: "Một nhóm phong cách", price: CONFIG.pricePack, text: "4-8 màu, bạn chọn 1 trong 10 nhóm" },
  { title: "Trọn bộ", price: CONFIG.priceAll, text: "Đủ 60 màu", all: true }
];
PACKS.forEach(p => {
  const el = document.createElement("div");
  el.className = p.all ? "plan hot" : "plan";
  el.innerHTML = `<h3>${p.title}</h3><div class="price">${p.price}</div><p>${p.text}</p><button class="btn${p.all ? "" : " ghost"}">Đặt mua</button>`;
  el.querySelector("button").onclick = () => order(p.all ? "trọn bộ 60 màu" : `nhóm ${GROUPS.find(g => g.id === group).name}`, p.price);
  $("plans").append(el);
});

function order(what, price) {
  $("orderText").textContent = `Mình muốn mua ${what} của Muse LUT, giá ${price}.`;
  $("contact").hidden = !CONFIG.contactUrl;
  if (CONFIG.contactUrl) $("contact").href = CONFIG.contactUrl;
  $("orderNote").textContent = CONFIG.contactUrl ? "Sao chép rồi gửi cho shop." : "Shop chưa mở nhận đơn.";
  $("order").showModal();
}
$("copy").onclick = () => navigator.clipboard.writeText($("orderText").textContent)
  .then(() => $("orderNote").textContent = "Đã sao chép.")
  .catch(() => $("orderNote").textContent = "Không sao chép được, hãy bôi đen để chép.");

show(group);
pick(0);
$("thumbs").firstChild.click();
