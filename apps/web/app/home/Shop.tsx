import type { ReactNode } from "react";

/** What is in the cart. Three prices whose tax, rounded a line at a time, comes to a cent too much. */
const CART: readonly { name: string; note: string; price: string; tile: string; art: ReactNode }[] =
  [
    {
      name: "Field notebook",
      note: "Dotted, two of them",
      price: "$12.00",
      tile: "#ffd9cd",
      art: (
        <>
          <rect x="12" y="8" width="17" height="24" rx="2.5" fill="#f2603a" />
          <path d="M24.5 8v24" stroke="#1b1f27" strokeWidth="1.6" />
          <rect x="15" y="13" width="6.5" height="4" rx="1" fill="#fff" />
        </>
      ),
    },
    {
      name: "Canvas tote",
      note: "Natural",
      price: "$22.00",
      tile: "#bfe8d0",
      art: (
        <>
          <path
            d="M15.5 16v-3.2a4.5 4.5 0 0 1 9 0V16"
            fill="none"
            stroke="#1b1f27"
            strokeWidth="1.6"
          />
          <path d="M11 15.5h18l1.6 16.5H9.4Z" fill="#fff" />
          <path d="M16 21.5h8v5h-8Z" fill="#1f8a5b" />
        </>
      ),
    },
    {
      name: "Enamel mug",
      note: "Blue rim",
      price: "$14.50",
      tile: "#cfe3ff",
      art: (
        <>
          <path d="M26 16.5h2a4 4 0 0 1 0 8h-2" fill="none" stroke="#146ef5" strokeWidth="2.4" />
          <path d="M10.5 12h16v14a4 4 0 0 1-4 4h-8a4 4 0 0 1-4-4Z" fill="#fff" />
          <path d="M10.5 12h16v2.6h-16Z" fill="#146ef5" />
        </>
      ),
    },
  ];

/**
 * The page somebody is building, as it runs beside the chat: a small shop at its checkout, whose
 * total is a cent off until the agent has put it right (`fixed`).
 */
export function Shop({ fixed }: { fixed: boolean }) {
  return (
    <div className="shop" data-fixed={fixed ? "" : undefined}>
      <p className="shop-bar">
        <b>Marlow</b>
        <span>Shop</span>
        <span>Journal</span>
      </p>
      <p className="shop-title">Checkout</p>
      {CART.map(({ name, note, price, tile, art }) => (
        <p className="shop-item" key={name}>
          <svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
            <rect width="40" height="40" rx="9" fill={tile} />
            {art}
          </svg>
          <span>
            <b>{name}</b>
            <small>{note}</small>
          </span>
          <span>{price}</span>
        </p>
      ))}
      <p className="shop-line">
        <span>Subtotal</span>
        <span>$48.50</span>
      </p>
      <p className="shop-line">
        <span>Tax</span>
        <span>$4.00</span>
      </p>
      <p className="shop-line shop-total">
        <span>Total</span>
        <span className="shop-sum">
          $52.5
          <span className="shop-cent">
            <i>1</i>
            <i>0</i>
          </span>
        </span>
      </p>
      <p className="shop-pay">Place order</p>
    </div>
  );
}
