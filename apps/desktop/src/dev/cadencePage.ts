/**
 * The site being built in the film (`?preview=film`): the home page of Cadence, an invented audio
 * editor, as wide as the browser beside the chat. Its line under Download is what the note asks
 * for, so it stays hidden until the agent has done it.
 */

const BARS = 96;
/** Where the words cut from the recording stood in it, in bars. */
const CUT = [41, 54] as const;

const bars = Array.from({ length: BARS }, (_, at) => {
  const phrase = Math.abs(Math.sin(at * 0.17) * Math.cos(at * 0.053));
  const height = Math.round(8 + 78 * phrase * (0.55 + 0.45 * Math.abs(Math.cos(at * 2.37))));
  const cut = at >= CUT[0] && at < CUT[1] ? ' class="cut"' : "";
  return `<i${cut} style="height:${height}%"></i>`;
}).join("");

export const CADENCE_TITLE = "Cadence";

/** `faces`: the @font-face rules of the window it stands in, whose fonts a frame does not share. */
export const cadencePage = (faces: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${CADENCE_TITLE}</title>
<style>
  ${faces}
  * { box-sizing: border-box; }
  html { height: 100%; }
  body {
    min-height: 100%; margin: 0; padding: 22px clamp(28px, 5vw, 44px) 36px;
    background: #fffdfa; color: #17130f;
    font: 15px/1.5 "Geist Variable", system-ui, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  header, .nav, .get, .bar { display: flex; align-items: center; }
  header { justify-content: space-between; }
  .logo { display: flex; align-items: center; gap: 9px; font-size: 18px; font-weight: 600; letter-spacing: -0.03em; }
  .logo b { display: flex; align-items: center; gap: 2.5px; }
  .logo b i { width: 3.5px; border-radius: 4px; background: #ff5b2e; }
  .nav { gap: 22px; color: #6a625a; font-size: 14px; }
  h1 { margin: 74px 0 0; font-size: clamp(52px, 11.4vw, 84px); font-weight: 600; line-height: 0.96; letter-spacing: -0.062em; }
  .lead { max-width: 25em; margin: 22px 0 0; color: #6a625a; font-size: 18px; line-height: 1.45; letter-spacing: -0.01em; }
  .get { gap: 10px; margin-top: 30px; }
  button { height: 46px; padding: 0 24px; border: 1px solid #ddd5cb; border-radius: 999px; background: none; color: inherit; font: 500 16px/1 "Geist Variable", system-ui, sans-serif; letter-spacing: -0.01em; }
  .download { border-color: #17130f; background: #17130f; color: #fffdfa; }
  small { display: block; margin: 12px 0 0 4px; color: #6a625a; font-size: 14px; }
  small[hidden] { display: block; visibility: hidden; }
  .editor { margin-top: 44px; padding: 20px 22px 24px; border: 1px solid #ece4da; border-radius: 20px; background: #ffffff; }
  .bar { justify-content: space-between; color: #6a625a; font-size: 13px; }
  .bar b { color: #17130f; font-weight: 500; }
  .wave { display: flex; align-items: center; justify-content: space-between; height: 92px; margin: 16px 0 18px; }
  .wave i { width: 3px; border-radius: 3px; background: #17130f; }
  .wave i.cut { background: #ff5b2e; opacity: 0.42; }
  .words { margin: 0; font-size: 18px; line-height: 1.5; letter-spacing: -0.012em; }
  .words s { color: #ff5b2e; text-decoration-thickness: 1.5px; }
</style>
</head>
<body>
  <header>
    <span class="logo"><b><i style="height:9px"></i><i style="height:19px"></i><i style="height:14px"></i><i style="height:7px"></i></b>Cadence</span>
    <span class="nav"><span>Features</span><span>Pricing</span><span>Docs</span></span>
  </header>
  <h1>Edit audio<br>like text.</h1>
  <p class="lead">Cut a sentence from the transcript and hear it leave the recording.</p>
  <div class="get" data-component="Download">
    <button class="download" type="button">Download</button>
    <button class="demo" type="button">View demo</button>
  </div>
  <small hidden>Version 2.4 · 48.2 MB</small>
  <section class="editor" data-component="Editor">
    <div class="bar"><b>Studio session</b><span>02:14 / 02:52</span></div>
    <div class="wave">${bars}</div>
    <p class="words">The first time we played it live, <s>well, um, actually,</s> the crowd knew every word.</p>
  </section>
</body>
</html>`;
