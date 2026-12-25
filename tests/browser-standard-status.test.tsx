import {test,expect} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {ChromeBrowser} from '../src/client/chrome-browser/ChromeBrowser';
test('ordinary browser omits the transfer status strip above website content',()=>{
 const html=renderToStaticMarkup(<ChromeBrowser interaction homepage active online/>);
 expect(html).not.toContain('class="chrome-status"');expect(html).not.toContain('刷新网页列表');
});
