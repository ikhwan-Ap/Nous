const fs = require('fs');
const http = require('http');
const envText = fs.readFileSync(process.env.HERMES_DIR + '/.env', 'utf8');
const mm = envText.match(/HERMES_V2_API_TOKEN=(.+)/);
const tok = mm ? mm[1].trim().replace(/^['"]|['"]$/g, '') : '';
const payload = JSON.parse(fs.readFileSync(process.env.HERMES_DIR + '/tmp/advisor-body.json', 'utf8'));

function req(method, path, body) {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({ host: '127.0.0.1', port: 8731, path, method,
      headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) }, timeout: 120000 },
      (res) => { let d=''; res.on('data',c=>d+=c); res.on('end',()=>resolve({status:res.statusCode, body:d})); });
    r.on('error', e => resolve({status:0, body:e.message}));
    r.on('timeout', () => { r.destroy(); resolve({status:0, body:'timeout'}); });
    if (data) r.write(data);
    r.end();
  });
}

(async () => {
  const start = await req('POST', '/api/advisor/run', payload);
  console.log('POST /api/advisor/run →', start.status);
  let job;
  try { job = JSON.parse(start.body); } catch { console.log('raw:', start.body.slice(0,400)); return; }
  const jobId = job.jobId || job.id || job.job?.id;
  console.log('jobId:', jobId, '| keys:', Object.keys(job).join(','));
  if (!jobId) { console.log('full:', JSON.stringify(job).slice(0,600)); return; }
  fs.writeFileSync(process.env.HERMES_DIR + '/tmp/advisor-jobid.txt', String(jobId));
  // poll
  for (let i = 0; i < 40; i++) {
    await new Promise(r => setTimeout(r, 6000));
    const p = await req('GET', '/api/advisor/jobs/' + jobId);
    let st; try { st = JSON.parse(p.body); } catch { console.log(i, 'poll parse fail', p.status, p.body.slice(0,150)); continue; }
    const status = st.status || st.state || st.job?.status;
    console.log(`poll ${i} [${Math.round((i*6))}s] status=${status}`);
    if (status === 'completed' || status === 'done' || status === 'failed' || status === 'error') {
      fs.writeFileSync(process.env.HERMES_DIR + '/tmp/advisor-result.json', JSON.stringify(st, null, 2));
      console.log('SAVED tmp/advisor-result.json (' + p.body.length + ' chars)');
      return;
    }
  }
  console.log('poll timeout after 240s — jobId saved, check later');
})();
