import { useState } from "react";
import { directoryId, GROUPS } from "../feature-catalog";
import { Arrow, SectionLink } from "../ui";
import { after, before, KEYS, keyFor } from "./ecosystem";
import { FeatureBoard } from "./FeatureBoard";
import { FeatureMark } from "./FeatureMark";
import { Glyph } from "./Glyph";

export function Plans() {
  const [selected, choose] = useState(() => keyFor("memory"));
  const next = after(selected);
  const prior = before(selected);
  return (
    <section className="plans" id="subscriptions" aria-labelledby="plans-title">
      <div className="wrap ecosystem">
        <div className="eco-heading">
          <h2 className="title" id="plans-title">
            {KEYS.length} features.
            <br />
            One ecosystem.
          </h2>
          <p>
            Bring your own subscriptions. Pick a key to see how the tools work together in one
            project.
          </p>
        </div>
        <FeatureBoard selected={selected} choose={choose} />
        <div className="eco-explore">
          <div className="eco-detail" aria-live="polite" aria-atomic="true">
            <h3>
              <SectionLink href={`#${directoryId(selected.id)}`}>
                <FeatureMark key={selected.id} id={selected.id} />
                {selected.title} <Arrow direction="up-right" />
              </SectionLink>
            </h3>
            <p>{selected.copy}</p>
          </div>
          <div className="eco-actions">
            <button
              type="button"
              className="eco-prev"
              aria-label={`Previous feature, ${prior.title}`}
              onClick={() => choose(prior)}
            >
              <Glyph name="left" />
            </button>
            <button type="button" className="eco-next" onClick={() => choose(next)}>
              <span>Next</span> {next.title}
              <Glyph name="right" />
            </button>
          </div>
        </div>
        <div className="eco-groups">
          {GROUPS.map((group) => (
            <button
              type="button"
              key={group.id}
              className="eco-group"
              aria-pressed={selected.group === group}
              onClick={() => choose(keyFor(group.entries[0]?.id ?? selected.id))}
            >
              {group.label} <span>{group.entries.length}</span>
            </button>
          ))}
          <label className="eco-choose">
            <Glyph name="sliders" /> Pick a feature <Glyph name="chevron" />
            <select
              aria-label="Pick a feature"
              value={selected.id}
              onChange={(e) => choose(keyFor(e.currentTarget.value))}
            >
              {GROUPS.map((group) => (
                <optgroup key={group.id} label={group.label}>
                  {group.entries.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.title}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          <SectionLink className="eco-all text-link" href="#features">
            All features <Arrow direction="down" />
          </SectionLink>
        </div>
      </div>
    </section>
  );
}
