export const markets = [
  { id: 'btc', code: 'BTC/USD', symbol: 'BTCUSD', name: 'Bitcoin', group: 'Crypto', mark: '₿', color: 'bitcoin', digits: 2 },
  { id: 'eth', code: 'ETH/USD', symbol: 'ETHUSD', name: 'Ethereum', group: 'Crypto', mark: 'Ξ', color: 'ethereum', digits: 2 },
  { id: 'gold', code: 'XAUUSD', name: 'Gold Spot', group: 'Metals', mark: 'Au', color: 'gold', digits: 2 },
  { id: 'silver', code: 'XAGUSD', name: 'Silver Spot', group: 'Metals', mark: 'Ag', color: 'silver', digits: 3 },
  { id: 'copper', code: 'XCUUSD', name: 'Copper Spot', group: 'Metals', mark: 'Cu', color: 'copper', digits: 4 },
];

export const ranges = ['1D', '1W', '1M', '3M', '1Y'];
export const rangeDays = { '1D': 1, '1W': 7, '1M': 30, '3M': 90, '1Y': 365 };
export const candleMinutes = {
  Crypto: { '1D': 5, '1W': 30, '1M': 120, '3M': 1440, '1Y': 1440 },
  Metals: { '1D': 5, '1W': 30, '1M': 1440, '3M': 1440, '1Y': 1440 },
};
export const marketSources = { Crypto: 'Binance.US', Metals: 'iTick' };
