import { type ComponentProps } from "solid-js"
import lion from "../assets/brand/lion.png"

// The brand mark is the lion artwork (apps/ui/src/assets/brand/lion.png), drawn in one red; the interface's
// own ground shows through it. `Logo` below is still the upstream lettering: the new-session wordmark's
// lodger and brick-breaker are built on the shape of those letters, so it stays until that piece is redone.

export const Mark = (props: { class?: string }) => {
  return <img data-component="logo-mark" src={lion} alt="" draggable={false} classList={{ [props.class ?? ""]: !!props.class }} />
}

export const Splash = (props: Pick<ComponentProps<"img">, "ref" | "class">) => {
  return <img ref={props.ref} data-component="logo-splash" src={lion} alt="" draggable={false} classList={{ [props.class ?? ""]: !!props.class }} />
}

/** The lion beside the name, for places that show the app's identity in one line. */
export const Lockup = (props: { class?: string }) => {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 234 42" fill="none" classList={{ [props.class ?? ""]: !!props.class }}>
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
        OPT HARNESS
      </text>
    </svg>
  )
}
