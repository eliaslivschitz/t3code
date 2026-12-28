import { listenForImages } from "./openImage.js";
import { listenForPromptLinks } from "./promptLinks.js";

// oxlint-disable-next-line unicorn/require-post-message-target-origin -- React Native accepts a single serialized message.
const post = (message) => window.ReactNativeWebView.postMessage(JSON.stringify(message));

listenForImages(post);
listenForPromptLinks(post);
