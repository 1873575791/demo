import { useState, useContext, memo } from "react";
import { ContextN } from "@/contexts/index.js";
import SvgIcon from "@/icon/icon.jsx";

export default function Context() {
  const [shared, setShared] = useState(0);
  const [local, setLocal] = useState(0);

  return (
    <>
      <div className="example-counters">
        <section className="example-counter">
          <h2 className="ui-section-title">共享计数</h2>
          <ContextN.Provider value={shared}>
            <SharedCounter />
          </ContextN.Provider>
          <MemoizedCounter value={shared} />
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" className="ui-button ui-button-secondary" onClick={() => setShared(shared - 1)}>减一</button>
            <button type="button" className="ui-button ui-button-primary" onClick={() => setShared(shared + 1)}>加一</button>
          </div>
        </section>
        <section className="example-counter">
          <h2 className="ui-section-title">本地计数</h2>
          <output className="example-counter-value">{local}</output>
          <button type="button" className="ui-button ui-button-primary" onClick={() => setLocal(local + 1)}>本地加一</button>
        </section>
      </div>
      <section className="example-path" aria-labelledby="example-path-title">
        <h2 id="example-path-title" className="ui-section-title">路径描边</h2>
        <SvgIcon />
      </section>
    </>
  );
}

function SharedCounter() {
  const shared = useContext(ContextN);
  return <output className="example-counter-value">{shared}</output>;
}

const MemoizedCounter = memo(function MemoizedCounter({ value }) {
  return <p className="example-counter-description">子组件接收的值为 {value}</p>;
});
