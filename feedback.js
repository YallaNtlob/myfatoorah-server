'use strict';
// Private post-delivery feedback. Disabled until explicitly configured.
const express = require('express');
const axios = require('axios');
const nodemailer = require('nodemailer');
const crypto = require('crypto');

const API_VERSION = '2025-01';
const DUE_PREFIX = 'YN_FB_DUE_';
const SENDING = 'YN_FB_SENDING';
const SENT = 'YN_FB_SENT';
const RATING_PREFIX = 'YN_FB_RATING_';
const RATINGS = Object.freeze({excellent:'ممتازة', good:'جيدة', improve:'بحاجة لتحسين'});
const locks = new Set();
const escapeHtml = x => String(x ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const tagsOf = order => String(order.tags || '').split(',').map(x => x.trim()).filter(Boolean);
const hasRating = tags => tags.some(x => x.startsWith(RATING_PREFIX));
const enabled = () => process.env.FEEDBACK_ENABLED === 'true';
const baseUrl = () => String(process.env.PUBLIC_BASE_URL || '').replace(/\/$/, '');
const configured = () => enabled() && /^[a-zA-Z0-9._-]{32,}$/.test(process.env.FEEDBACK_SECRET || '') && /^[a-zA-Z0-9._-]{32,}$/.test(process.env.FEEDBACK_CRON_SECRET || '') && /^https:\/\//.test(baseUrl());
// An isolated one-order test; does not enable scheduled sending. Remove before production merge.
const testConfigured = () => !enabled() && process.env.FEEDBACK_SINGLE_TEST_ENABLED === 'true' && /^\d{5,20}$/.test(process.env.FEEDBACK_TEST_ORDER_ID || '') && /^[a-zA-Z0-9._-]{32,}$/.test(process.env.FEEDBACK_SECRET || '') && /^[a-zA-Z0-9._-]{32,}$/.test(process.env.FEEDBACK_TEST_SECRET || '') && /^https:\/\//.test(baseUrl()) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(process.env.FEEDBACK_TEST_EMAIL || '');

function shopify() {
  const {SHOPIFY_STORE, SHOPIFY_TOKEN} = process.env;
  if (!SHOPIFY_STORE || !SHOPIFY_TOKEN || !/^[a-z0-9][a-z0-9.-]+$/i.test(SHOPIFY_STORE)) throw Error('Shopify configuration missing');
  return axios.create({baseURL:`https://${SHOPIFY_STORE}/admin/api/${API_VERSION}`,headers:{'X-Shopify-Access-Token':SHOPIFY_TOKEN},timeout:18000});
}
function mailer() {
  const {SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS} = process.env;
  if (![SMTP_HOST,SMTP_PORT,SMTP_USER,SMTP_PASS].every(Boolean)) throw Error('SMTP configuration missing');
  return nodemailer.createTransport({host:SMTP_HOST,port:Number(SMTP_PORT),secure:Number(SMTP_PORT)===465,auth:{user:SMTP_USER,pass:SMTP_PASS},connectionTimeout:12000,greetingTimeout:12000,socketTimeout:20000});
}
function customerEmail(order) {
  const email = order.email || order.customer?.email || String(order.note || '').match(/(?:الإيميل|البريد الإلكتروني)\s*[:：]\s*([^\s<>]+@[^\s<>]+\.[^\s<>]+)/i)?.[1];
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '')) ? String(email).trim() : '';
}
function dueTag(time = Date.now() + 24*60*60*1000) {return `${DUE_PREFIX}${new Date(time).toISOString().replace(/[-:.]/g,'').slice(0,15)}Z`;}
function dueDate(tag) {
  const m = /^YN_FB_DUE_(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(tag);
  return m ? Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`) : NaN;
}
function sign(orderId, type, expiry) {
  const message = `${orderId}.${type}.${expiry}`;
  return crypto.createHmac('sha256', process.env.FEEDBACK_SECRET).update(message).digest('hex');
}
function token(orderId, type, expiry) {return `${orderId}.${type}.${expiry}.${sign(orderId,type,expiry)}`;}
function readToken(value) {
  if (!configured() && !testConfigured()) return null;
  const m = /^(\d{5,20})\.(excellent|good|improve)\.(\d{10,13})\.([0-9a-f]{64})$/.exec(String(value||''));
  if (!m || Date.now()>Number(m[3])*1000) return null;
  if (!configured() && (!testConfigured() || m[1] !== process.env.FEEDBACK_TEST_ORDER_ID)) return null;
  const want=Buffer.from(sign(m[1],m[2],m[3]),'hex'), got=Buffer.from(m[4],'hex');
  return want.length===got.length && crypto.timingSafeEqual(want,got) ? {id:m[1],type:m[2]} : null;
}
async function getOrder(id) {
  const {data} = await shopify().get(`/orders/${id}.json`);
  if (!data.order || !tagsOf(data.order).includes('MyFatoorah')) throw Error('Not eligible');
  return data.order;
}
async function saveTags(order, nextTags) {
  return (await shopify().put(`/orders/${order.id}.json`,{order:{id:Number(order.id),tags:[...new Set(nextTags)].join(', ')}})).data.order;
}
function htmlPage(title, msg, action) {
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head><body style="background:#f5f8f6;font-family:Arial,sans-serif;text-align:center;padding:45px 12px;color:#18342b"><main style="background:white;max-width:530px;margin:auto;border-radius:20px;padding:35px"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(msg)}</p>${action||''}</main></body></html>`;
}
function feedbackEmail(order) {
  const exp=Math.floor(Date.now()/1000)+30*86400;
  const urls = Object.fromEntries(Object.keys(RATINGS).map(k => [k,`${baseUrl()}/feedback?token=${encodeURIComponent(token(String(order.id),k,exp))}`]));
  const button=(key,emoji,label)=>`<p><a href="${escapeHtml(urls[key])}" style="display:block;background:#e6f4ea;color:#175b32;padding:14px;border-radius:10px;text-decoration:none;font-size:17px">${emoji} ${label}</a></p>`;
  return {subject:'💚 كيف كانت تجربتك مع Yalla Ntlob؟',html:`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"></head><body style="font-family:Arial,sans-serif;color:#243b31;background:#f6faf8;padding:22px"><div style="max-width:530px;margin:auto;background:white;border-radius:16px;padding:26px"><h2>Yalla Ntlob 💚</h2><p>أهلاً فيك! نتمنى يكون طلبك وصل لأحبابك وأسعدهم 🥰</p><p><strong>كيف كانت تجربتك معنا؟</strong></p>${button('excellent','😍','ممتازة')}${button('good','😊','جيدة')}${button('improve','😕','بحاجة لتحسين')}<p>رأيك سرّي وبيساعدنا نطوّر خدمتنا. شكراً لثقتك! 💚</p><p style="font-size:12px;color:#697c71">رقم الطلب: ${escapeHtml(order.name||'')}</p></div></body></html>`};
}
// Deliberate 2-step feedback: GET displays confirmation only, POST saves. This avoids email link scanners recording ratings.
function registerFeedback(app) {
  const router = express.Router();
  router.use((req,res,next)=>{res.set({'Cache-Control':'no-store','X-Frame-Options':'DENY','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"}); next();});
  router.get('/',(req,res)=>{
    const parsed=readToken(req.query.token);
    if (!parsed) return res.status(400).type('html').send(htmlPage('الرابط غير صالح','انتهت صلاحية الرابط أو الخدمة غير مفعّلة.'));
    const label=`تأكيد التقييم: ${RATINGS[parsed.type]}`;
    res.type('html').send(htmlPage('Yalla Ntlob 💚','تقييمك سرّي وما رح يظهر على المتجر.',`<form method="POST" action="/feedback"><input type="hidden" name="token" value="${escapeHtml(req.query.token)}"><button type="submit" style="font:inherit;background:#1a7d47;color:white;border:0;border-radius:8px;padding:12px 24px;cursor:pointer">${escapeHtml(label)}</button></form>`));
  });
  router.post('/',express.urlencoded({extended:false,limit:'4kb'}),async(req,res)=>{
    const parsed=readToken(req.body.token);
    if(!parsed) return res.status(400).type('html').send(htmlPage('الرابط غير صالح','انتهت صلاحية الرابط أو الخدمة غير مفعّلة.'));
    if (locks.has(parsed.id)) return res.status(409).type('html').send(htmlPage('حاولي مجدداً','هناك عملية أخرى لهذا الطلب.'));
    locks.add(parsed.id);
    try {
      const order=await getOrder(parsed.id), tags=tagsOf(order);
      if (!configured() && (String(order.name) !== '#1049' || customerEmail(order).toLowerCase() !== process.env.FEEDBACK_TEST_EMAIL.toLowerCase())) return res.status(403).type('html').send(htmlPage('غير مسموح','هذا التقييم ليس ضمن الاختبار.')); 
      if(!tags.includes(SENT)) return res.status(400).type('html').send(htmlPage('التقييم غير متاح','ما تم إرسال طلب تقييم لهذا الطلب بعد.'));
      if(hasRating(tags)) return res.type('html').send(htmlPage('شكراً 💚','تم تسجيل تقييم لهذا الطلب مسبقاً.'));
      await saveTags(order,[...tags,`${RATING_PREFIX}${parsed.type.toUpperCase()}`]);
      return res.type('html').send(htmlPage('شكراً على رأيك 💚','تم حفظ تقييمك بسرية.'));
    } catch(e) {console.error('FEEDBACK SUBMIT:',e.response?.status||e.message);return res.status(502).type('html').send(htmlPage('تعذّر تسجيل التقييم','حاولي مرة ثانية لاحقاً.'));}
    finally {locks.delete(parsed.id);}
  });
 // Safe feedback preview - no emails or Shopify access
app.get('/feedback-preview', (req, res) => {
  res.type('html').send(`
    <!DOCTYPE html>
    <html lang="ar" dir="rtl">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>Yalla Ntlob - Feedback Preview</title>
    </head>
    <body style="font-family:Arial;text-align:center;
                 padding:40px;background:#f8faf8;">

      <h2>💚 Yalla Ntlob</h2>

      <h3>كيف كانت تجربتك معنا؟</h3>

      <p>شكراً لثقتك فينا! 🌷</p>
      <p>رأيك بيساعدنا نقدم خدمة أحلى دائماً.</p>

      <div style="max-width:320px;margin:auto;">

        <p style="background:#e6f4ea;padding:15px;
                  border-radius:12px;">
          😍 ممتازة
        </p>

        <p style="background:#e6f4ea;padding:15px;
                  border-radius:12px;">
          🙂 جيدة
        </p>

        <p style="background:#e6f4ea;padding:15px;
                  border-radius:12px;">
          😕 بحاجة لتحسين
        </p>

      </div>

      <p>مع محبتنا، فريق Yalla Ntlob 💚</p>
      <small>معاينة تجريبية فقط - الاختيارات غير مفعّلة</small>

    </body>
    </html>
  `);
});
  app.use('/feedback',router);

  // ONE-ORDER TEST ONLY: intended for staging; remove before merging into main.
  app.post('/internal/feedback-single-test', async (req, res) => {
    if (!testConfigured()) return res.status(503).json({error:'Single-order test disabled'});
    const supplied = Buffer.from(String(req.get('x-feedback-test-secret') || ''));
    const expected = Buffer.from(process.env.FEEDBACK_TEST_SECRET);
    if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
      return res.status(403).json({error:'Forbidden'});
    }
    const id = process.env.FEEDBACK_TEST_ORDER_ID;
    if (locks.has(id)) return res.status(409).json({error:'In progress'});
    locks.add(id);
    try {
      let order = await getOrder(id);
      let tags = tagsOf(order);
      const address = customerEmail(order);
      if (String(order.name) !== '#1049' ||
          address.toLowerCase() !== process.env.FEEDBACK_TEST_EMAIL.toLowerCase() ||
          !tags.includes('YN_STAGE_DELIVERED') || !tags.includes('YN_SENT_DELIVERED')) {
        return res.status(403).json({error:'Order not eligible for this test'});
      }
      if (tags.includes(SENT) || tags.includes(SENDING) || hasRating(tags)) {
        return res.status(409).json({error:'Already sent, sending, or rated'});
      }
      // Set an in-flight marker before SMTP. If delivery is uncertain, do not retry automatically.
      order = await saveTags(order, [...tags, SENDING]);
      try {
        const email = feedbackEmail(order);
        await mailer().sendMail({
          from: {name:'Yalla Ntlob',address:process.env.SMTP_FROM || process.env.SMTP_USER},
          to: address, subject: email.subject, html: email.html
        });
      } catch (e) {
        console.error('SINGLE TEST EMAIL UNCERTAIN', e.code || e.message);
        return res.status(502).json({error:'SMTP result uncertain; inspect order tags before retrying'});
      }
      try {
        await saveTags(order, [...tagsOf(order).filter(t => t !== SENDING), SENT]);
        return res.json({ok:true,order:'#1049',sentTo:'configured test email'});
      } catch (e) {
        console.error('SINGLE TEST TAG UPDATE UNCERTAIN', e.response?.status || e.message);
        return res.status(502).json({error:'Email may have been sent; tag update failed, do not retry'});
      }
    } catch (e) {
      console.error('SINGLE TEST ERROR', e.response?.status || e.message);
      return res.status(502).json({error:'Test failed; check server logs'});
    } finally { locks.delete(id); }
  });

  // Configure an external scheduler to POST here every 15-30 min. Never GET, never expose secret in URL.
  app.post('/internal/feedback-dispatch', async(req,res)=>{
    if(!configured()) return res.status(503).json({error:'Feedback disabled or missing settings'});
    const provided=Buffer.from(String(req.get('x-feedback-cron-secret')||''));
    const expected=Buffer.from(process.env.FEEDBACK_CRON_SECRET);
    if(provided.length!==expected.length || !crypto.timingSafeEqual(provided,expected)) return res.status(403).json({error:'Forbidden'});
    let scanned=0,sent=0,skipped=0,uncertain=0,errors=0;
    try {
      // Shopify order list is paginated, never trust the first 50 only.
      let url='/orders.json',params={status:'any',limit:250,fields:'id,name,email,customer,note,tags,created_at',created_at_min:new Date(Date.now()-45*86400000).toISOString()};
      for(let page=0;page<10;page++) {
        const result=await shopify().get(url,{params});
        for(const order of result.data.orders||[]) {
          scanned++;
          const tags=tagsOf(order), due=tags.find(t=>t.startsWith(DUE_PREFIX));
          if(!tags.includes('MyFatoorah')||!tags.includes('YN_STAGE_DELIVERED')||!tags.includes('YN_SENT_DELIVERED')||!due||!Number.isFinite(dueDate(due))||Date.now()<dueDate(due)||tags.includes(SENT)||tags.includes(SENDING)) {skipped++;continue;}
          const id=String(order.id);
          if(locks.has(id)){skipped++;continue;}
          locks.add(id);
          try {
            let current=await getOrder(id), nowTags=tagsOf(current);
            if(nowTags.includes(SENT)||nowTags.includes(SENDING)||!nowTags.includes(due)){skipped++;continue;}
            const to=customerEmail(current);
            if(!to){skipped++;continue;}
            // Durable in-flight marker; if SMTP outcome is uncertain, halt and investigate manually.
            current=await saveTags(current,[...nowTags,SENDING]);
            try {
              const email=feedbackEmail(current);
              await mailer().sendMail({from:{name:'Yalla Ntlob',address:process.env.SMTP_FROM||process.env.SMTP_USER},to,subject:email.subject,html:email.html});
            } catch(e) {uncertain++;console.error('FEEDBACK EMAIL UNCERTAIN',id,e.code||e.message);continue;}
            try {await saveTags(current,[...tagsOf(current).filter(t=>t!==SENDING),SENT]);sent++;}
            catch(e) {uncertain++;console.error('FEEDBACK TAG UPDATE UNCERTAIN',id,e.response?.status||e.message);}
          } catch(e){errors++;console.error('FEEDBACK ORDER ERROR',id,e.response?.status||e.message);}
          finally{locks.delete(id);}
        }
        const header=String(result.headers.link||'');
        const next=header.split(',').find(x=>/rel="next"/.test(x));
        const match=next&&next.match(/<([^>]+)>/);
        if(!match)break;
        url=match[1];params=undefined;
      }
      res.json({scanned,sent,skipped,uncertain,errors});
    } catch(e){console.error('FEEDBACK DISPATCH:',e.response?.status||e.message);res.status(502).json({error:'Dispatch failed',scanned,sent,uncertain,errors});}
  });
}
module.exports={registerFeedback,dueTag};
