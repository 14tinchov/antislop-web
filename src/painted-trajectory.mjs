export function centralPaint(png) {
  const bins = new Map();
  let count = 0;
  for (let y = Math.floor(png.height * .12); y < png.height * .8; y += 6) {
    for (let x = Math.floor(png.width * .16); x < png.width * .84; x += 6) {
      const i = (y * png.width + x) * 4;
      if (png.data[i+3] < 230) continue;
      const rgb = Array.from(png.data.subarray(i,i+3));
      const key = rgb.map(v => Math.floor(v/32)).join(',');
      const bin = bins.get(key) ?? {count:0,sum:[0,0,0]};
      count++; bin.count++; rgb.forEach((v,j) => bin.sum[j]+=v); bins.set(key,bin);
    }
  }
  return [...bins.values()].sort((a,b) => b.count-a.count).slice(0,5).map(b => ({
    rgb:b.sum.map(v=>Math.round(v/b.count)),share:Math.round(b.count/count*1000)/1000,
  }));
}
