"""Optional real Chromium gate for the offline fixture only."""
import os,pathlib,subprocess
from playwright.sync_api import sync_playwright,expect
ROOT=pathlib.Path(__file__).resolve().parent
p=subprocess.Popen(['node',str(ROOT/'preview.mjs')],stdout=subprocess.PIPE,text=True)
try:
 url=p.stdout.readline().strip().split('preview: ',1)[1]
 assert url.startswith('http://127.0.0.1:')
 with sync_playwright() as pw:
  browser=pw.chromium.launch(headless=True,chromium_sandbox=True,executable_path=os.environ['CHROMIUM_PATH'],args=['--disable-dev-shm-usage','--disable-gpu'])
  page=browser.new_page(viewport={'width':390,'height':844},service_workers='block')
  errors=[];foreign=[]
  page.on('pageerror',lambda e:errors.append(str(e)))
  def route(r):
   if r.request.url.startswith(url):r.continue_()
   else:foreign.append(r.request.url);r.abort()
  page.route('**/*',route)
  page.goto(url)
  button=lambda text:page.get_by_role('button',name=text,exact=True)
  entries=page.locator('.entry')
  status=page.locator('#status')
  expect(status).to_contain_text('Nothing is loaded')
  expect(entries).to_have_count(0)
  page.locator('summary').click()
  expect(page.locator('#count')).to_have_text('0 local read requests')
  page.locator('summary').click()
  refresh=button('Refresh history')
  refresh.focus();page.keyboard.press('Enter')
  expect(entries).to_have_count(3);expect(status).to_have_text('3 loaded records · More available')
  expect(page.locator('.chip')).to_have_text(['Reconciling','Waiting','Leased'])
  assert page.locator('.entry').first.inner_text().find('This is not a receipt.')>=0
  assert page.evaluate("document.activeElement.id==='refresh'")
  screenshot=os.environ.get('RETRY_HISTORY_SCREENSHOT')
  if screenshot:
   page.screenshot(path=screenshot,full_page=True)
  button('Load more').focus();page.keyboard.press('Enter')
  expect(entries).to_have_count(5);expect(status).to_have_text('5 loaded records · End of this pass')
  assert page.evaluate("document.activeElement.id==='panel-title'")
  expect(page.locator('.chip')).to_have_text(['Reconciling','Waiting','Leased','Settled','Unavailable'])
  assert page.get_by_text('Settlement is reported by the projection; task completion is not implied.',exact=True).is_visible()
  assert button('Load more').is_hidden()
  page.locator('summary').click()
  for control in ['Switch actor','Switch workspace','Switch routine','Advance revision']:
   old=entries.first.inner_text()
   button(control).click();expect(entries).to_have_count(0);expect(status).to_contain_text('Nothing is loaded')
   refresh.click();expect(entries).to_have_count(3);assert entries.first.inner_text()!=old
  button('Hold next read').click();refresh.click();expect(status).to_contain_text('Reading selected')
  button('Switch routine').click();refresh.click();expect(entries).to_have_count(3)
  current=entries.first.inner_text()
  button('Release held reads').focus();page.keyboard.press('Enter')
  assert page.evaluate("document.activeElement.id==='release'")
  assert entries.first.inner_text()==current
  button('Hold next read').click();refresh.click();button('Disconnect').click()
  expect(entries).to_have_count(0);expect(page.locator('.scope')).to_have_count(0)
  button('Release held reads').click();button('Reconnect').click();expect(status).to_contain_text('Nothing is loaded')
  expect(entries).to_have_count(0)
  refresh.click();expect(entries).to_have_count(3)
  button('Corrupt next read').click();button('Load more').click();expect(entries).to_have_count(0);expect(status).to_contain_text('Prior entries were cleared')
  refresh.click();expect(entries).to_have_count(3)
  button('Fail next read').click();button('Load more').click();expect(entries).to_have_count(0);expect(status).to_contain_text('History unavailable')
  refresh.click();expect(entries).to_have_count(3)
  page.locator('summary').click()
  page.locator('html').evaluate("e=>e.style.fontSize='32px'")
  for width in [320,390,1440]:
   page.set_viewport_size({'width':width,'height':844})
   assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'),width
   refresh.focus();page.keyboard.press('Enter');expect(entries).to_have_count(3)
   button('Load more').focus();page.keyboard.press('Enter');expect(entries).to_have_count(5)
   assert page.evaluate("document.activeElement.id==='panel-title'")
   assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'),width
  assert not errors,errors
  assert not foreign,foreign
  assert page.evaluate('localStorage.length===0&&sessionStorage.length===0')
  browser.close()
 print('Sandboxed Chromium PASS: explicit read/continuation, scope ABA, stale/offline, malformed and unavailable, keyboard focus, 320/390/1440 at 200%, no outbound or storage.')
finally:
 p.terminate();p.wait(timeout=15)
