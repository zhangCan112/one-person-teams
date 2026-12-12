import { type ComponentProps } from "solid-js"
import lion from "../assets/brand/lion.png"

// The brand mark is the lion artwork (apps/ui/src/assets/brand/lion.png), drawn in one red; the interface's
// own ground shows through it. `Lockup` below is the wordmark: the lion beside the name in one line. Its
// viewBox is measured for the text it draws (Inter SemiBold 25px, letter-spacing 1), so changing the text
// means re-measuring the viewBox and re-scaling the call sites' widths to keep their heights.
// The name is an expression child on purpose: the wordmark is artwork, not copy, so the copy lint skips it.
// The viewBox is measured in Inter, the default UI font; a wider font the user picks would run past it, so the
// SVG does not clip and the name stays whole.

export const Mark = (props: { class?: string }) => {
  return <img data-component="logo-mark" src={lion} alt="" draggable={false} classList={{ [props.class ?? ""]: !!props.class }} />
}

export const Splash = (props: Pick<ComponentProps<"img">, "ref" | "class">) => {
  return <img ref={props.ref} data-component="logo-splash" src={lion} alt="" draggable={false} classList={{ [props.class ?? ""]: !!props.class }} />
}

/** The lion beside the name, for places that show the app's identity in one line. */
export const Lockup = (props: { class?: string }) => {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 318 42"
      fill="none"
      overflow="visible"
      classList={{ [props.class ?? ""]: !!props.class }}
    >
      <image href={lion} x="0" y="0" width="42" height="42" />
      <text
        x="50"
        y="30"
        font-family="var(--font-family-sans)"
        font-size="25"
        font-weight="600"
        letter-spacing="1"
        fill="var(--icon-strong-base)"
      >
        {"ONE PERSON TEAMS"}
      </text>
    </svg>
  )
}
