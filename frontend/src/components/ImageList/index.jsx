import { useRef, useState } from "react";
import { Tabs, Swiper } from "antd-mobile";
import Dom from "./Dom";
import "./index.scss";

const palettes = [
  { name: "Espresso", colors: ["#ace0ff", "#bcffbd", "#e4fabd", "#ffcfac", "#c6c5f6", "#fbcfe8", "#e9bcff"] },
  { name: "Coffee Latte", colors: ["#ffcfac", "#c6c5f6", "#fbcfe8"] },
  { name: "Cappuccino", colors: ["#e4fabd", "#ffcfac"] },
  { name: "Americano", colors: ["#bcffbd"] },
  { name: "Flat White", colors: ["#ffcfac", "#c6c5f6", "#fbcfe8", "#e9bcff", "#ace0ff", "#bcffbd"] },
  { name: "Caramel Macchiato", colors: ["#c6c5f6", "#fbcfe8", "#e9bcff", "#ace0ff", "#bcffbd"] },
  { name: "Cafe Mocha", colors: ["#fbcfe8", "#e9bcff", "#e4fabd", "#ffcfac", "#c6c5f6"] },
];

const slides = palettes.flatMap(({ name, colors }) =>
  colors.map((color, index) => ({ name, color, key: `${name}-${index}` })),
);

export default function ImageList() {
  const swiper = useRef(null);
  const dom = useRef(null);
  const [active, setActive] = useState(palettes[0].name);

  function selectPalette(name) {
    if (name === active) return;
    setActive(name);
    swiper.current?.swipeTo(slides.findIndex(slide => slide.name === name));
  }

  return (
    <section className="image-list" aria-labelledby="palette-title">
      <h2 id="palette-title" className="ui-section-title">色卡轮播</h2>
      <div className="palette-view">
        <Tabs activeKey={active} onChange={selectPalette}>
          {palettes.map(({ name, colors }) => (
            <Tabs.Tab key={name} title={`${name} · ${colors.length}`} />
          ))}
        </Tabs>
        <Swiper ref={swiper} indicator={() => null} onIndexChange={index => setActive(slides[index].name)}>
          {slides.map(({ name, color, key }) => (
            <Swiper.Item key={key}>
              <div className="palette-slide" style={{ backgroundColor: color }}>
                <strong>{name}</strong>
                <span>{color.toUpperCase()}</span>
              </div>
            </Swiper.Item>
          ))}
        </Swiper>
      </div>
      <Dom ref={dom} />
    </section>
  );
}
