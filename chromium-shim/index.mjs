// The browser programs were written for Vercel Sandbox, where Chromium comes
// from @sparticuz/chromium. In the runner image it is Playwright's own build.
import {chromium} from 'playwright-core';
export default {executablePath:async()=>chromium.executablePath()};
