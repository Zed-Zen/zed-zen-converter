// Forge calls this with { mode }. Babel 8's preset-react picks the JSX dev
// runtime unless told otherwise, and React 19's production build has no
// jsxDEV, so the packaged app rendered a blank window.
module.exports = (_env, { mode } = {}) => ({
  target: 'web',
  optimization: { minimize: false }, // see webpack.main.config.js
  module: {
    rules: [
      {
        test: /\.jsx?$/,
        exclude: /node_modules/,
        use: {
          loader: 'babel-loader',
          options: {
            presets: [
              ['@babel/preset-react', {
                runtime: 'automatic',
                development: mode === 'development'
              }]
            ]
          }
        }
      },
      {
        test: /\.css$/,
        use: ['style-loader', 'css-loader', 'postcss-loader']
      },
      {
        // Emitted next to main_window/index.html: the packaged page is loaded
        // from file:// and Forge sets an empty publicPath, so URLs are
        // relative to that page.
        test: /\.woff2?$/,
        type: 'asset/resource',
        generator: {
          filename: 'fonts/[name][ext]',
          outputPath: 'main_window/',
          publicPath: mode === 'development' ? '/main_window/' : ''
        }
      }
    ]
  },
  resolve: {
    extensions: ['.js', '.jsx'],
    fallback: {
      "path": false,
      "fs": false,
      "events": false,
      "util": false,
      "stream": false
    }
  }
});
