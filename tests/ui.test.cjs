/*
 * UI tests for Crypto Pay (Selenium WebDriver, Node.js)
 * Run:  node --env-file=.env tests/ui.test.cjs
 * Env:  SITE_PASSWORD (required), BASE_URL (default http://localhost:3000), HEADLESS=1
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { Builder, By, until } = require('selenium-webdriver');
const chrome = require('selenium-webdriver/chrome');

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const PASSWORD = process.env.SITE_PASSWORD;
const WAIT = 10000;
const PAY_AMOUNT = process.env.PAY_AMOUNT || '0.0005'; // amount for TC-09/TC-10

let driver;
const shared = {}; // data passed between tests (TC-09 -> TC-10)

class Skip extends Error {}

/* ---------- helpers ---------- */

const $ = (css) => driver.wait(until.elementLocated(By.css(css)), WAIT, `Not found: ${css}`);

async function visible(css) {
  const el = await $(css);
  await driver.wait(until.elementIsVisible(el), WAIT, `Not visible: ${css}`);
  return el;
}

async function click(css) {
  const el = await visible(css);
  await driver.executeScript('arguments[0].scrollIntoView({block:"center"})', el);
  try {
    await el.click();
  } catch (e) {
    // A toast notification can cover the element for a moment: fall back to a JS click
    if (e.name !== 'ElementClickInterceptedError') throw e;
    await driver.executeScript('arguments[0].click()', el);
  }
}

async function type(css, text) {
  const el = await visible(css);
  await el.clear();
  await el.sendKeys(text);
}

// Sets #amount the same way a user typing would (fires the "input" event)
async function setAmount(value) {
  await visible('#amount');
  await driver.executeScript(
    "const e=document.querySelector('#amount');e.value=arguments[0];e.dispatchEvent(new Event('input',{bubbles:true}));",
    value,
  );
}

async function text(css) {
  return (await driver.findElement(By.css(css)).getText()).trim();
}

async function waitText(css, re, msg) {
  await driver.wait(async () => {
    try { return re.test(await text(css)); } catch { return false; }
  }, WAIT, msg || `Text of ${css} did not match ${re}`);
}

async function waitCount(css, n) {
  await driver.wait(async () => (await driver.findElements(By.css(css))).length === n, WAIT,
    `Expected ${n} elements: ${css}`);
}

async function count(css) {
  return (await driver.findElements(By.css(css))).length;
}

async function isShown(css) {
  try { return await driver.findElement(By.css(css)).isDisplayed(); } catch { return false; }
}

async function toast(kind, re) {
  await driver.wait(async () => {
    const els = await driver.findElements(By.css(`.toast.${kind}`));
    for (const el of els) { if (re.test(await el.getText())) return true; }
    return false;
  }, WAIT, `No ${kind} toast matching ${re}`);
}

async function openTab(name) {
  await click(`.tab[data-tab="${name}"]`);
  await driver.wait(until.elementLocated(By.css(`.tab.active[data-tab="${name}"]`)), WAIT);
}

async function balance() {
  return Number(await text('#balNum'));
}

async function waitBalance(expected) {
  await driver.wait(async () => {
    try { return Math.abs((await balance()) - expected) < 1e-9; } catch { return false; }
  }, WAIT, `Balance did not become ${expected}`);
}

/* ---------- test cases ---------- */

const tests = [
  ['TC-01', 'Login with a wrong password', async () => {
    await driver.get(BASE);
    await visible('#loginScreen');
    await type('#pw', 'wrong-password-123');
    await click('#loginBtn');
    await toast('err', /.+/);
    assert.ok(await isShown('#loginScreen'), 'Login screen must stay visible');
    assert.ok(!(await isShown('main')), 'Main screen must stay hidden');
  }],

  ['TC-02', 'Login with the correct password', async () => {
    await type('#pw', PASSWORD);
    await click('#loginBtn');
    await visible('main');
    assert.ok(!(await isShown('#loginScreen')), 'Login screen must be hidden');
  }],

  ['TC-03', 'Create a client', async () => {
    shared.name = 'Test Client';
    shared.email = `test.${Date.now()}@example.com`;
    await type('#cName', shared.name);
    await type('#cMail', shared.email);
    await click('#createClient');
    await waitText('#clientBox .client-name', new RegExp(`^${shared.name}$`));
    assert.strictEqual(await text('#clientBox .client-email'), shared.email);
    await waitBalance(0);
  }],

  ['TC-04', 'Invalid amount is rejected', async () => {
    await openTab('crypto');
    await setAmount('abc');
    await waitText('#amountHint', /Некорректная сумма/);
    const cls = await (await $('#amount')).getAttribute('class');
    assert.ok(cls.includes('invalid'), 'Amount field must be marked invalid');
    await click('#actionBtn');
    await toast('err', /.+/);
    assert.strictEqual(await count('.pay'), 0, 'No payment must be created');
  }],

  ['TC-05', 'Pay from balance with insufficient funds', async () => {
    await openTab('balance');
    await setAmount('0.002');
    await waitText('#amountHint', /Недостаточно средств/);
    await click('#actionBtn');
    await toast('err', /.+/);
    assert.strictEqual(await count('.pay'), 0, 'No payment must be created');
  }],

  ['TC-06', 'Crypto payment: address is issued, status PENDING', async () => {
    await openTab('crypto');
    await setAmount('0.001');
    await click('#actionBtn');
    await waitCount('.pay', 1);
    await visible('.pay .badge.PENDING');
    assert.match(await text('.pay .pay-title'), /Оплата криптой/);
    await visible('.pay .addr');
    assert.match(await text('.pay .addr'), /^0x[0-9a-fA-F]{40}$/);
  }],

  ['TC-07', 'Top-up: address is issued, status PENDING', async () => {
    await openTab('topup');
    await setAmount('0.005');
    await click('#actionBtn');
    await waitCount('.pay', 2);
    // newest payment is shown first
    const first = (await driver.findElements(By.css('.pay')))[0];
    assert.match(await first.findElement(By.css('.pay-title')).getText(), /Пополнение/);
    assert.match(await first.findElement(By.css('.addr')).getText(), /^0x[0-9a-fA-F]{40}$/);
  }],

  ['TC-08', 'Payment list filters', async () => {
    await click('[data-filter="active"]');
    await waitCount('.pay', 2);
    await click('[data-filter="done"]');
    await waitText('#list .empty', /Ничего не найдено/);
    await click('[data-filter="all"]');
    await waitCount('.pay', 2);
    assert.strictEqual(await text('#cAll'), '2');
  }],

  ['TC-09', 'Pay from balance (existing client with funds)', async () => {
    await click('#anotherClient');
    await $('#clientChoices .choice');
    const choices = await driver.findElements(By.css('#clientChoices .choice'));
    let picked = null;
    for (const ch of choices) {
      const bal = parseFloat(await ch.findElement(By.css('b')).getAttribute('textContent'));
      if (bal >= Number(PAY_AMOUNT)) { picked = ch; break; }
    }
    if (!picked) throw new Skip('No client with balance >= ' + PAY_AMOUNT + ' ETH (top up one via MetaMask first)');
    // The choice buttons animate in and toasts may overlap them, so click via JS
    await driver.executeScript('arguments[0].scrollIntoView({block:"center"});arguments[0].click();', picked);
    await toast('info', /Выбран клиент/);
    await waitCount('.pay', 0);
    shared.before = await balance();
    await openTab('balance');
    await setAmount(PAY_AMOUNT);
    await click('#actionBtn');
    await toast('ok', /Оплачено/);
    await visible('.pay .badge.COMPLETED');
    await waitBalance(shared.before - Number(PAY_AMOUNT));
  }],

  ['TC-10', 'Refund a balance payment', async () => {
    if (shared.before === undefined) throw new Skip('TC-09 was skipped');
    await click('[data-refund]');
    await visible('#refundDlg');
    await click('#refundOk');
    await toast('ok', /Возврат выполнен/);
    await visible('.pay .badge.REFUNDED');
    await waitBalance(shared.before);
  }],

  ['TC-11', 'Logout', async () => {
    await click('#logoutSite');
    await visible('#loginScreen');
    assert.ok(!(await isShown('main')), 'Main screen must be hidden');
  }],
];

/* ---------- runner ---------- */

async function main() {
  if (!PASSWORD) {
    console.error('SITE_PASSWORD is not set. Run: node --env-file=.env tests/ui.test.cjs');
    process.exit(2);
  }
  const options = new chrome.Options().addArguments('--window-size=1280,1100');
  if (process.env.HEADLESS) options.addArguments('--headless=new');
  driver = await new Builder().forBrowser('chrome').setChromeOptions(options).build();

  const shots = path.join(__dirname, 'screenshots');
  const results = [];

  try {
    for (const [id, name, fn] of tests) {
      try {
        await fn();
        results.push([id, name, 'PASS', '']);
      } catch (e) {
        if (e instanceof Skip) {
          results.push([id, name, 'SKIP', e.message]);
        } else {
          results.push([id, name, 'FAIL', String(e.message).split('\n')[0]]);
          try {
            fs.mkdirSync(shots, { recursive: true });
            fs.writeFileSync(path.join(shots, `${id}.png`), await driver.takeScreenshot(), 'base64');
          } catch {}
        }
      }
      const r = results[results.length - 1];
      console.log(`${r[2].padEnd(5)} ${id}  ${name}${r[3] ? '  -> ' + r[3] : ''}`);
    }
  } finally {
    await driver.quit();
  }

  const n = (s) => results.filter((r) => r[2] === s).length;
  console.log(`\nPASS ${n('PASS')}   FAIL ${n('FAIL')}   SKIP ${n('SKIP')}   (total ${results.length})`);
  process.exit(n('FAIL') ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
