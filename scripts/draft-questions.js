#!/usr/bin/env node
// scripts/draft-questions.js  (Whenly)
//
// Fills questions from whenly-question-drafts.json INTO the sheet's existing
// empty dated rows (your 3-a-day scaffold), matching on the date in column A.
// It writes columns B–H (category | question | image | answer | min | max |
// explainer) and leaves the image column blank for scripts/add-images.js.
//
// SAFETY
//   • Only ever writes into rows whose QUESTION cell (C) is empty — it will
//     never overwrite a question you already have.
//   • If a date has fewer empty slots than drafts, it fills what it can and
//     tells you which ones didn't fit.
//   • --dry-run shows exactly what it would fill and writes nothing.
//
// Reuses image-search.config.json (sheetId + googleServiceAccount, Editor).
//
//   node scripts/draft-questions.js            fill the slots
//   node scripts/draft-questions.js --dry-run  preview only

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CONFIG_PATH = path.join(__dirname, '..', 'image-search.config.json');
const DRAFTS_PATH = path.join(__dirname, '..', 'whenly-question-drafts.json');
const DRY_RUN = process.argv.slice(2).includes('--dry-run');

async function main() {
  const config = loadConfig(['sheetId', 'googleServiceAccount']);
  const drafts = JSON.parse(fs.readFileSync(DRAFTS_PATH, 'utf8'));
  if (!Array.isArray(drafts) || !drafts.length) { console.error('No drafts found.'); process.exit(1); }

  const token = await getAccessToken(config.googleServiceAccount);
  const tab = await getFirstTabTitle(config.sheetId, token);
  const rows = await fetchRows(config.sheetId, token, tab); // index 0 = sheet row 2

  // Map each date -> queue of empty-question row numbers, in sheet order.
  const emptyByDate = {};
  const inSheet = new Set(); // "date|question" already in the sheet
  rows.forEach((r, i) => {
    const date = (r[0] || '').trim();
    const question = (r[2] || '').trim();
    if (date && !question) (emptyByDate[date] ||= []).push(i + 2);
    if (date && question) inSheet.add(`${date}|${question}`);
  });

  const updates = [];
  const noSlot = [];
  let alreadyIn = 0;
  for (const d of drafts) {
    // Earlier batches that are already in the sheet: skip quietly.
    if (inSheet.has(`${(d.date || '').trim()}|${(d.question || '').trim()}`)) { alreadyIn++; continue; }
    const slots = emptyByDate[(d.date || '').trim()];
    if (!slots || !slots.length) { noSlot.push(`${d.date} — "${(d.question||'').slice(0,40)}…"`); continue; }
    const row = slots.shift();
    // B..H  (image column D left blank for the Pexels step)
    updates.push({ range: `${tab}!B${row}:H${row}`, values: [[d.category, d.question, '', d.answer, d.min, d.max, d.explainer]], _row: row, _q: d.question });
  }

  console.log('');
  if (alreadyIn) console.log(`${alreadyIn} draft(s) are already in the sheet, skipped.`);
  console.log(`${DRY_RUN ? '[DRY RUN] Would fill' : 'Filling'} ${updates.length} slot(s) on tab "${tab}".`);
  if (DRY_RUN) updates.forEach(u => console.log(`   row ${u._row}: ${String(u._q).slice(0,55)}`));

  if (!DRY_RUN && updates.length) {
    await batchWrite(config.sheetId, token, updates.map(({ range, values }) => ({ range, values })));
    console.log('Done. The questions are now in your dated rows.');
  }
  if (noSlot.length) {
    console.log('');
    console.log(`${noSlot.length} draft(s) had no empty slot for their date (add more rows for that day, or they are already filled):`);
    noSlot.forEach(s => console.log(`  ${s}`));
  }
}

function loadConfig(required) {
  if (!fs.existsSync(CONFIG_PATH)) { console.error(`Missing ${CONFIG_PATH} — copy image-search.config.example.json and fill it in.`); process.exit(1); }
  const c = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  for (const k of required) if (!c[k]) { console.error(`config is missing "${k}"`); process.exit(1); }
  return c;
}
function base64url(b){return b.toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');}
async function getAccessToken(sa){
  const now=Math.floor(Date.now()/1000);
  const unsigned=`${base64url(Buffer.from(JSON.stringify({alg:'RS256',typ:'JWT'})))}.${base64url(Buffer.from(JSON.stringify({iss:sa.client_email,scope:'https://www.googleapis.com/auth/spreadsheets',aud:'https://oauth2.googleapis.com/token',exp:now+3600,iat:now})))}`;
  const signer=crypto.createSign('RSA-SHA256');signer.update(unsigned);signer.end();
  const jwt=`${unsigned}.${base64url(signer.sign(sa.private_key))}`;
  const res=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:jwt})});
  if(!res.ok)throw new Error(`Google auth failed: ${await res.text()}`);
  return (await res.json()).access_token;
}
async function getFirstTabTitle(sheetId,token){
  const res=await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${sheetId}?fields=sheets.properties(sheetId,title)`,{headers:{Authorization:`Bearer ${token}`}});
  if(!res.ok)throw new Error(`Failed to read metadata: ${await res.text()}`);
  const sheets=(await res.json()).sheets||[];
  const first=sheets.find(s=>s.properties&&s.properties.sheetId===0)||sheets[0];
  if(!first)throw new Error('No tabs found');
  return first.properties.title;
}
async function fetchRows(sheetId,token,tab){
  const res=await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(`${tab}!A2:H`)}`,{headers:{Authorization:`Bearer ${token}`}});
  if(!res.ok)throw new Error(`Failed to read sheet: ${await res.text()}`);
  return (await res.json()).values||[];
}
async function batchWrite(sheetId,token,data){
  const res=await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values:batchUpdate`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({valueInputOption:'RAW',data})});
  if(!res.ok)throw new Error(`Failed to write: ${await res.text()}`);
}
main().catch(err=>{console.error(err);process.exit(1);});
