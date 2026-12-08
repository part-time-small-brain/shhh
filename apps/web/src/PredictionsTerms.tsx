import './predict.css'

export function PredictionsTerms({ onConfirm }: { onConfirm: () => void }) {
  return (
    <div className="predict gate">
      <section className="panel">
        <div className="panel-head">
          <h2>Before you predict.</h2>
        </div>
        <div className="panel-body">
          <p>I am not a resident or citizen of, located in, or acting for a company of any place World restricts.</p>
          <details>
            <summary>See the list</summary>
            <p>
              Australia, Belgium, Burundi, the Central African Republic, the Democratic Republic of the Congo, Ethiopia, France, Germany, Iraq, Italy, Japan, Lebanon, Libya,
              Myanmar, the Netherlands, Nicaragua, Poland, Singapore, Somalia, South Sudan, Sudan, Taiwan, Thailand, the US Minor Outlying Islands, Venezuela, Yemen, Zimbabwe, and
              every place on the list you confirmed when you connected.
            </p>
          </details>
          <button className="wide hot" onClick={onConfirm}>
            I confirm
          </button>
        </div>
      </section>
    </div>
  )
}

export const PredictionsOff = () => (
  <div className="predict gate">
    <section className="panel">
      <div className="panel-head">
        <h2>Predictions</h2>
      </div>
      <div className="panel-body">
        <p>Predictions aren't open here yet.</p>
      </div>
    </section>
  </div>
)
