import assert from 'node:assert/strict'
import { startPreview } from './preview.mjs'

const pw = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright')
const preview = await startPreview()
let browser
try {
  browser = await pw.chromium.launch({
    headless: true, chromiumSandbox: true, executablePath: process.env.CHROMIUM_PATH,
    args: ['--disable-dev-shm-usage', '--disable-gpu'],
  })
  const page = await browser.newPage({ viewport: {width: 390, height: 844} })
  page.setDefaultTimeout(8_000)
  const errors = [], foreign = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => route.request().url().startsWith(preview.url) ?
    route.continue() : (foreign.push(route.request().url()), route.abort()))
  await page.goto(preview.url)
  const viewport = page.getByRole('region', { name: 'Conversation transcript' })
  const button = name => page.getByRole('button', { name, exact: true })
  const atLatest = el => el.scrollHeight - el.clientHeight - el.scrollTop <= 2
  const anchor = el => {
    const edge = el.getBoundingClientRect().top + el.clientTop
    const row = [...el.querySelectorAll('li:not(.transcript-viewport__divider)')].find(li => li.getBoundingClientRect().bottom > edge)
    return {text:row.textContent, offset:row.getBoundingClientRect().top - edge}
  }
  await viewport.getByText(/A · Sample 26:/).waitFor()
  assert.equal(await viewport.evaluate(atLatest), true)
  await button('Add sample message').click()
  assert.equal(await viewport.evaluate(atLatest), true)
  assert.equal(await button('Jump to latest').isVisible(), false)
  assert.equal(await viewport.locator('img').count(), 0)
  assert.match(await viewport.getByText(/New sample 27/).textContent(), /<img/)
  await viewport.evaluate(el => { el.scrollTop -= 1 })
  await button('Jump to latest').waitFor()
  await viewport.focus()
  await page.keyboard.press('PageUp')
  await button('Jump to latest').waitFor()
  await viewport.evaluate(async element => {
    let last = element.scrollTop, stable = 0
    while (stable < 8) {
      await new Promise(requestAnimationFrame)
      const current = element.scrollTop
      stable = current === last ? stable + 1 : 0
      last = current
    }
  })
  const before = await viewport.evaluate(anchor)
  assert.notEqual(await viewport.evaluate(atLatest), true)
  await button('Expand earlier sample').click()
  assert.deepEqual(await viewport.evaluate(anchor), before)
  await button('Add sample message').click()
  await button('Add sample message').click()
  assert.deepEqual(await viewport.evaluate(anchor), before)
  assert.equal(await page.getByRole('status').textContent(), '2 unseen messages')
  assert.equal(await viewport.getByText('New messages',{exact:true}).count(), 1)
  assert.match(await viewport.getByText('New messages',{exact:true}).evaluate(el=>el.nextElementSibling.textContent), /New sample 28/)
  if (process.env.TRANSCRIPT_SCREENSHOT_PATH) {
    await page.screenshot({ path: process.env.TRANSCRIPT_SCREENSHOT_PATH, fullPage: true })
  }
  await button('Jump to latest').focus()
  await page.keyboard.press('Enter')
  assert.equal(await viewport.evaluate(atLatest), true)
  assert.equal(await viewport.evaluate(el => el === document.activeElement), true)
  assert.equal(await page.getByRole('status').textContent(), '')
  assert.equal(await viewport.getByText('New messages',{exact:true}).count(), 0)
  await page.keyboard.press('Home')
  await button('Jump to latest').waitFor()
  await viewport.evaluate(async element => {
    for (let frame = 0; frame < 8; frame++) await new Promise(requestAnimationFrame)
  })
  await button('Add sample message').click()
  await button('Switch example conversation').click()
  await button('Deliver old example').click()
  assert.equal(await viewport.getByText(/A · /).count(), 0)
  assert.equal(await viewport.getByText(/Retired scope/).count(), 0)
  assert.equal(await viewport.getByText(/B · Sample/).count(), 26)
  assert.equal(await viewport.evaluate(atLatest), true)
  assert.equal(await page.getByRole('status').textContent(), '')
  for (const width of [320,390,1440]) {
    await page.setViewportSize({width,height:844})
    await page.locator('html').evaluate(element => { element.style.fontSize = '32px' })
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth), String(width))
    assert.ok(await viewport.evaluate(element=>element.scrollWidth<=element.clientWidth), String(width))
    await viewport.focus()
    assert.ok(await viewport.evaluate(element=>document.activeElement===element))
  }
  const retirements = await page.evaluate(async () => {
    const { mountTranscriptViewport } = await import('/view.ts')
    const target = document.createElement('div')
    document.body.append(target)
    const outcomes = []
    for (const scenario of ['activate', 'malformed', 'dispose', 'same']) {
      const instance = mountTranscriptViewport(target)
      const stale = instance.activate()
      let switched = false
      const old = [{id:'old',text:'Synthetic retired snapshot'}]
      const wrapped = new Proxy(old, {
        getOwnPropertyDescriptor(object, key) {
          if (!switched) {
            switched = true
            if (scenario === 'dispose') instance.dispose()
            else (scenario === 'same' ? stale : instance.activate())([{id:'current',text:'Synthetic current snapshot'}])
            if (scenario === 'malformed') throw new Error('Synthetic invalid descriptor')
          }
          return Reflect.getOwnPropertyDescriptor(object, key)
        },
      })
      outcomes.push([stale(wrapped), target.textContent.includes('Synthetic retired snapshot'),
        target.textContent.includes('Synthetic current snapshot')])
      instance.dispose()
    }
    const instance = mountTranscriptViewport(target)
    const stale = instance.activate()
    const records = Array.from({length: 30}, (_, i)=>({id:String(i),text:'Fictional long reading sentence. '.repeat(10)}))
    stale(records)
    const region = target.querySelector('[role=region]')
    region.scrollTo({ top: 0, behavior: 'instant' })
    region.dispatchEvent(new Event('scroll'))
    target.querySelector('button').focus({ preventScroll: true })
    region.addEventListener('focus', () => {
      instance.activate()([{id:'current',text:'Synthetic current snapshot'}])
    }, { once: true })
    region.scrollTo({ top: region.scrollHeight, behavior: 'instant' })
    outcomes.push([stale([{id:'old',text:'Synthetic retired snapshot'}]),
      target.textContent.includes('Synthetic retired snapshot'), target.textContent.includes('Synthetic current snapshot')])
    instance.dispose()
    const nested = mountTranscriptViewport(target)
    nested.activate()(records)
    const nestedRegion = target.querySelector('[role=region]')
    nestedRegion.scrollTo({top:0,behavior:'instant'})
    nestedRegion.dispatchEvent(new Event('scroll'))
    target.querySelector('button').focus({preventScroll:true})
    nestedRegion.addEventListener('focus', () => {
      nested.activate()([{id:'current',text:'Synthetic current snapshot'}])
    }, {once:true})
    const outer = nested.activate()
    outcomes.push([outer([{id:'old',text:'Synthetic retired snapshot'}]),
      target.textContent.includes('Synthetic retired snapshot'), target.textContent.includes('Synthetic current snapshot')])
    nested.dispose()
    target.remove()
    return outcomes
  })
  assert.deepEqual(retirements, [[false,false,true],[false,false,true],[false,false,false],[false,false,true],[false,false,true],[false,false,true]])
  assert.deepEqual(errors, [])
  assert.deepEqual(foreign, [])
  console.log('Sandboxed Chromium: keyboard scroll anchor, literal text, unseen divider/count, explicit focus-restoring jump, reentrant scope retirement, 320/390/1440 at 200%, no foreign requests')
} finally {
  await browser?.close()
  await preview.close()
}
