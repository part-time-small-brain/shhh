import { Odds } from './Odds.tsx'

export function PredictionsTerms({ onConfirm }: { onConfirm: () => void }) {
  return (
    <div className="trade">
      <main>
        <h1>Before you predict.</h1>
        <p>
          World keeps more places out. I am not a resident or citizen of, located in, or acting for a company of Australia, Belgium, Burundi, the Central African Republic, the
          Democratic Republic of the Congo, Ethiopia, France, Germany, Iraq, Italy, Japan, Lebanon, Libya, Myanmar, the Netherlands, Nicaragua, Poland, Singapore, Somalia, South
          Sudan, Sudan, Taiwan, Thailand, the US Minor Outlying Islands, Venezuela, Yemen or Zimbabwe, or any place on the list I confirmed when I connected.
        </p>
        <button className="wide" onClick={onConfirm}>
          I confirm
        </button>
      </main>
      <Odds market={undefined} />
    </div>
  )
}

export const PredictionsOff = ({ blocked }: { blocked: boolean }) => (
  <div className="trade">
    <main>
      <h1>What happens next?</h1>
      <p>{blocked ? "Predictions aren't available where you are: World restricts this region." : "Predictions aren't open here yet."}</p>
    </main>
    <Odds market={undefined} />
  </div>
)
