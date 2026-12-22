module.exports = {
  entry: './src/main.js',
  target: 'electron-main',
  // The bundle is loaded from disk, so minifying gains nothing, and the built-in
  // minifier of webpack 5.113+ generates invalid code for @pdf-lib/upng (the
  // packaged app then dies at startup with a SyntaxError).
  optimization: { minimize: false },
  externals: {
    'sharp': 'commonjs2 sharp',
    'pdf-parse': 'commonjs2 pdf-parse',
    'ffmpeg-static': 'commonjs2 ffmpeg-static'
  },
  module: {
    rules: [
      {
        test: /\.js$/,
        exclude: /node_modules/,
        use: {
          loader: 'babel-loader'
        }
      }
    ]
  }
};
