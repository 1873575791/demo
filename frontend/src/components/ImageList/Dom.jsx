import { forwardRef, useImperativeHandle, useState } from "react";

const uniqueValues = [...new Set([1, 1, 2, 3, 3, 4, 2, 25])];

const Dom = forwardRef(function Dom(props, ref) {
  const [list, setList] = useState(uniqueValues);
  useImperativeHandle(ref, () => ({ setData: () => list }), [list]);

  return (
    <div className="palette-values">
      <span>去重结果</span>
      <output>{list.length ? list.join(" · ") : "集合为空"}</output>
      <button
        type="button"
        className="ui-button ui-button-secondary"
        onClick={() => setList(list.length ? [] : uniqueValues)}
      >
        {list.length ? "清空集合" : "恢复示例"}
      </button>
    </div>
  );
});

export default Dom;
