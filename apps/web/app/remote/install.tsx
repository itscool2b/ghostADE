import { type FormEvent, useId, useState } from "react";
import { useHome } from "./around";
import { parsePairing } from "./client";

/**
 * The offer to have the page as an app: at the head of the list, until it is taken or closed, and
 * then never again. The browser asks where it can; on an iPhone a person does it by hand.
 */
export function HomeOffer() {
  const [{ way, settled, device }, home] = useHome();
  const handheld = device !== "computer";
  const id = useId();
  if (!way || settled !== false) return null;
  return (
    <section className="remote-offer remote-app-offer" aria-labelledby={id}>
      <img src="/icon-192.png" alt="" width="40" height="40" />
      <div>
        <strong id={id}>
          {handheld ? "Put Ghost on your home screen" : "Have Ghost as an app of its own"}
        </strong>
        <p>It opens like any other app, and tells you when an agent needs you.</p>
        {way === "steps" ? <Steps /> : null}
        {way === "prompt" ? (
          <button
            type="button"
            className="g-button remote-button remote-quiet"
            onClick={() => void home.install()}
          >
            {handheld ? "Add to home screen" : "Install"}
          </button>
        ) : null}
      </div>
      <button
        type="button"
        className="remote-icon"
        aria-label="Close this offer"
        onClick={() => void home.settle()}
      >
        <Cross />
      </button>
    </section>
  );
}

/** What a person does on an iPhone or an iPad, whose browsers have no question to ask for it. */
function Steps() {
  return (
    <ol className="remote-numbered">
      <li>Tap Share in your browser. It may be behind the three dots.</li>
      <li>Choose Add to Home Screen.</li>
    </ol>
  );
}

/** Why an iPhone's browser shows no notifications of a page, and what to do instead. */
export function HomeSteps() {
  return (
    <div className="remote-offer remote-first-home">
      <p>
        On an iPhone or iPad a page can tell you things once it is on your home screen, as an app.
      </p>
      <Steps />
      <p>
        Open Ghost there and pair it with your computer. It has pairings of its own, apart from this
        browser’s.
      </p>
    </div>
  );
}

/** Why a text is no pairing link of this page, or its part after the `#`. */
function linkIn(text: string): { readonly link: string } | { readonly error: string } {
  const words = text.trim();
  const mark = words.indexOf("#");
  const link = `#${mark < 0 ? words : words.slice(mark + 1)}`;
  if (!parsePairing(link))
    return {
      error: "That is not a whole pairing link. Copy it again from Ghost on your computer.",
    };
  // Another site has another relay, and the computer is not to be found at this one.
  const site = mark > 0 && URL.canParse(words) ? new URL(words).host : location.host;
  return site === location.host
    ? { link }
    : { error: `That link is for ${site}, and this page is ${location.host}. Open it there.` };
}

/**
 * Pairs by a link that was copied. The page as an app has no address bar to put one in, and an
 * iPhone opens a scanned one in the browser.
 */
export function PairByLink({ onLink }: { readonly onLink: (link: string) => void }) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const id = useId();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found = linkIn(text);
    if ("error" in found) setError(found.error);
    else onLink(found.link);
  };
  return (
    <form className="remote-paste" onSubmit={submit}>
      <label htmlFor={id}>Pairing link</label>
      <input
        id={id}
        className="g-input"
        type="text"
        inputMode="url"
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="go"
        placeholder="Paste it here"
        value={text}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => {
          setText(event.currentTarget.value);
          setError("");
        }}
      />
      {error ? (
        <p className="remote-error" id={`${id}-error`} role="alert">
          {error}
        </p>
      ) : null}
      <button
        type="submit"
        className="g-button g-button-primary remote-button"
        disabled={!text.trim()}
      >
        Go on
      </button>
    </form>
  );
}

/** The way from an iPhone's browser, where a scanned code opens, to the app on its home screen. */
export function CopyForApp({ link }: { readonly link: string }) {
  const [said, setSaid] = useState("");
  return (
    <div className="remote-for-app">
      <p>
        {said ||
          "Is Ghost on your home screen? It pairs by itself: copy this link and paste it there."}
      </p>
      <button
        type="button"
        className="g-button g-button-ghost g-button-44"
        onClick={() => {
          navigator.clipboard.writeText(`${location.origin}/remote${link}`).then(
            () => setSaid("Copied. Open Ghost on your home screen and paste it there."),
            () =>
              setSaid("This browser could not copy it. Copy the link on your computer instead."),
          );
        }}
      >
        Copy link
      </button>
    </div>
  );
}

function Cross() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="m4 4 8 8M12 4l-8 8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}
