import {runChromeSurface} from './surface-dom';
import {createLocalEdits} from './local-edits';
import {createNetworkPreview} from './network-preview';
import {CHROME_TAGS,CHROME_ATTRS,CHROME_STYLES} from '../../shared/chrome-browser';
runChromeSurface({tags:CHROME_TAGS,attrs:CHROME_ATTRS,styles:CHROME_STYLES},createLocalEdits,createNetworkPreview);
