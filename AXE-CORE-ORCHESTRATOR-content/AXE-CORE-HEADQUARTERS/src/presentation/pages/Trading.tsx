/**
 * Trading tab — professional desk.
 * Primary surface is Trading Intel (chart, agent, research, MetaAPI).
 *
 * 2 dec: hier stond een eigen kopbalk ("Markets · Trading desk · Agent ·
 * Chart · MetaAPI" + External apps) met een eigen achtergrond, boven de plaat.
 * TradingIntel had zijn kopbalk al bewust weggehaald ("één balk in plaats van
 * drie"); de externe links staan nu in TradingTopbar.
 */
import TradingIntel from '@/presentation/pages/TradingIntel';
import { usePhoneApp } from '@/presentation/pages/phone/usePhoneApp';
import PhoneTrading from '@/presentation/pages/phone/PhoneTrading';

export default function Trading() {
  const phone = usePhoneApp();
  if (phone) return <PhoneTrading />;
  // display: contents -- een omhulling met h-full en overflow: hidden at de
  // ondermarge van de plaat op (674 tegen 661 px elders). Zo staat de plaat
  // precies zoals op /trading-intel.
  return (
    <div className="axe-trading-desk-v3 contents" data-axe-trading-desk="v3">
      <TradingIntel />
    </div>
  );
}
