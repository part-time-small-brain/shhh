import './predict.css'

export function PredictionsTerms({ onConfirm }: { onConfirm: () => void }) {
  return (
    <div className="predict gate">
      <section className="panel">
        <div className="panel-head">
          <h2>Before you predict.</h2>
        </div>
        <div className="panel-body">
          <p>
            World keeps more places out. I am not a resident or citizen of, located in, or acting for a company of Australia, Belgium, Burundi, the Central African Republic, the
            Democratic Republic of the Congo, Ethiopia, France, Germany, Iraq, Italy, Japan, Lebanon, Libya, Myanmar, the Netherlands, Nicaragua, Poland, Singapore, Somalia, South
            Sudan, Sudan, Taiwan, Thailand, the US Minor Outlying Islands, Venezuela, Yemen or Zimbabwe, or any place on the list I confirmed when I connected.
          </p>
          <button className="wide hot" onClick={onConfirm}>
            I confirm
          </button>
        </div>
      </section>
    </div>
  )
}

export const PredictionsOff = ({ blocked }: { blocked: boolean }) => (
  <div className="predict gate">
    <section className="panel">
      <div className="panel-head">
        <h2>Predictions</h2>
      </div>
      <div className="panel-body">
        <p>{blocked ? "Predictions aren't available where you are." : "Predictions aren't open here yet."}</p>
      </div>
    </section>
  </div>
)
